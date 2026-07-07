const { test, expect } = require("@playwright/test");
const path = require("path");
const { pathToFileURL } = require("url");

// The app is a single static HTML file with no build step and no dev server.
// We drive the real file over file:// and exercise both the in-page pure
// helpers (exposed as globals by the inline <script>) and the rendered UI.
const FILE_URL = pathToFileURL(
  path.resolve(__dirname, "..", "Candidate_Risk_Dashboard.html")
).href;

// Fail the test on any uncaught page error or console.error — this also proves
// the CSP inline-script hash is correct (a stale hash blocks the script and
// leaves #root empty).
async function gotoApp(page) {
  const errors = [];
  page.on("pageerror", (err) => errors.push("pageerror: " + err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push("console.error: " + msg.text());
  });
  await page.goto(FILE_URL);
  await page.waitForFunction(
    () => typeof getRiskTier === "function" && typeof decodeReview === "function"
  );
  return errors;
}

test.describe("app boot", () => {
  test("mounts and renders the header (CSP hash valid)", async ({ page }) => {
    const errors = await gotoApp(page);
    await expect(
      page.getByRole("heading", { name: "Candidate Fraud Risk Assessment" })
    ).toBeVisible();
    const rootChildren = await page.evaluate(
      () => document.getElementById("root").children.length
    );
    expect(rootChildren).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});

test.describe("getRiskTier boundaries + non-finite safety", () => {
  test("maps scores to the correct tier and never fabricates CRITICAL from junk", async ({
    page,
  }) => {
    await gotoApp(page);
    const t = await page.evaluate(() => ({
      s0: getRiskTier(0).level,
      s30: getRiskTier(30).level,
      s31: getRiskTier(31).level,
      s70: getRiskTier(70).level,
      s71: getRiskTier(71).level,
      s120: getRiskTier(120).level,
      s121: getRiskTier(121).level,
      nan: getRiskTier(NaN).level,
      str: getRiskTier("abc").level,
    }));
    expect(t.s0).toBe("LOW");
    expect(t.s30).toBe("LOW");
    expect(t.s31).toBe("MODERATE");
    expect(t.s70).toBe("MODERATE");
    expect(t.s71).toBe("HIGH");
    expect(t.s120).toBe("HIGH");
    expect(t.s121).toBe("CRITICAL");
    // Regression guard: bad input must degrade to LOW, not silently CRITICAL.
    expect(t.nan).toBe("LOW");
    expect(t.str).toBe("LOW");
  });
});

test.describe("encode/decode round-trip", () => {
  test("preserves fields and valid scores; unset categories default to -1", async ({
    page,
  }) => {
    await gotoApp(page);
    const decoded = await page.evaluate(() => {
      const code = encodeReview({
        v: 1,
        n: "Alice Candidate",
        ro: "Senior Engineer",
        a: "Bob Reviewer",
        d: "2026-07-07",
        s: { digital_footprint: 20, resume_authenticity: 10 },
      });
      return decodeReview(code);
    });
    expect(decoded.name).toBe("Alice Candidate");
    expect(decoded.role).toBe("Senior Engineer");
    expect(decoded.assessor).toBe("Bob Reviewer");
    expect(decoded.date).toBe("2026-07-07");
    expect(decoded.scores.digital_footprint).toBe(20);
    expect(decoded.scores.resume_authenticity).toBe(10);
    expect(decoded.scores.phone_contact).toBe(-1);
    expect(typeof decoded.id).toBe("string");
  });

  test("rejects a malformed date rather than displaying arbitrary text", async ({
    page,
  }) => {
    await gotoApp(page);
    const date = await page.evaluate(() => {
      const code = encodeReview({ v: 1, d: "not-a-date", s: {} });
      return decodeReview(code).date;
    });
    expect(date).toBe("");
  });

  test("returns null on garbage input", async ({ page }) => {
    await gotoApp(page);
    const results = await page.evaluate(() => [
      decodeReview("!!!not base64!!!"),
      decodeReview(""),
      decodeReview("////"),
    ]);
    for (const r of results) expect(r).toBeNull();
  });
});

test.describe("malicious ?r= payload is neutralized (security regression)", () => {
  test("clamps out-of-range / wrong-type / infinite scores to the -1 sentinel", async ({
    page,
  }) => {
    await gotoApp(page);
    const out = await page.evaluate(() => {
      const code = encodeReview({
        v: 1,
        s: {
          digital_footprint: 99999, // out of range (max 20)
          resume_authenticity: "abc", // wrong type
          phone_contact: -5, // negative non-sentinel
          geo_consistency: 3.7, // not one of the defined levels
        },
      });
      const decoded = decodeReview(code);
      const total = getReviewerTotal(decoded).score;
      return { scores: decoded.scores, total, tier: getRiskTier(total).level };
    });
    expect(out.scores.digital_footprint).toBe(-1);
    expect(out.scores.resume_authenticity).toBe(-1);
    expect(out.scores.phone_contact).toBe(-1);
    expect(out.scores.geo_consistency).toBe(-1);
    expect(Number.isNaN(out.total)).toBe(false);
    expect(out.total).toBe(0);
    expect(out.tier).toBe("LOW");
  });

  test("rejects JSON Infinity (1e400) that JSON.parse would otherwise accept", async ({
    page,
  }) => {
    await gotoApp(page);
    const score = await page.evaluate(() => {
      // Hand-craft the payload so the raw JSON literally contains 1e400,
      // which JSON.parse turns into Infinity (unreachable via JSON.stringify).
      const json = '{"v":1,"s":{"digital_footprint":1e400}}';
      const bytes = new TextEncoder().encode(json);
      const binary = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
      const code = btoa(binary)
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=/g, "");
      return decodeReview(code).scores.digital_footprint;
    });
    expect(score).toBe(-1);
  });

  test("one poisoned reviewer cannot flip an otherwise-clean panel", async ({
    page,
  }) => {
    await gotoApp(page);
    const res = await page.evaluate(() => {
      const good = decodeReview(
        encodeReview({ v: 1, a: "Honest", s: { digital_footprint: 5 } })
      );
      const evil = decodeReview(
        encodeReview({ v: 1, a: "Evil", s: { digital_footprint: "poison" } })
      );
      const agg = aggregateReviews([good, evil]);
      return {
        composite: agg.compositeScore,
        tier: getRiskTier(Math.round(agg.compositeScore)).level,
      };
    });
    expect(Number.isNaN(res.composite)).toBe(false);
    expect(res.tier).not.toBe("CRITICAL");
  });
});

test.describe("aggregateReviews", () => {
  test("averages per-category scores across reviewers", async ({ page }) => {
    await gotoApp(page);
    const agg = await page.evaluate(() => {
      const r1 = decodeReview(
        encodeReview({ v: 1, a: "A", s: { digital_footprint: 20 } })
      );
      const r2 = decodeReview(
        encodeReview({ v: 1, a: "B", s: { digital_footprint: 0 } })
      );
      const a = aggregateReviews([r1, r2]);
      return {
        avg: a.perCategory.digital_footprint.avg,
        count: a.reviewCount,
      };
    });
    expect(agg.avg).toBe(10);
    expect(agg.count).toBe(2);
  });
});

test.describe("UI modes", () => {
  test("switches between Example, Assess, and Panel View", async ({ page }) => {
    const errors = await gotoApp(page);

    await page.getByRole("button", { name: "New Assessment" }).click();
    await expect(page.getByPlaceholder("Candidate name")).toBeVisible();

    await page.getByRole("button", { name: "Panel View" }).click();
    await expect(
      page.getByPlaceholder(/Paste a review link/i)
    ).toBeVisible();

    await page
      .getByRole("button", { name: "Example: Flagged Candidate" })
      .click();
    await expect(page.getByText(/CRITICAL RISK/i)).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("loads a shared multi-reviewer link straight into Panel View", async ({
    page,
  }) => {
    await gotoApp(page);
    const twoParams = await page.evaluate(() => {
      const a = encodeReview({
        v: 1,
        a: "Reviewer One",
        s: { digital_footprint: 20 },
      });
      const b = encodeReview({
        v: 1,
        a: "Reviewer Two",
        s: { digital_footprint: 0 },
      });
      return "?r=" + a + "&r=" + b;
    });
    await page.goto(FILE_URL + twoParams);
    await expect(page.getByText("Panel Score")).toBeVisible();
    // Both reviewers render (each appears in several places — assert the table cell).
    await expect(page.getByRole("cell", { name: "Reviewer One" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Reviewer Two" })).toBeVisible();
    await expect(page.getByText("2 reviewers")).toBeVisible();
  });
});
