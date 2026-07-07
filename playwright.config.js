const { defineConfig, devices } = require("@playwright/test");

// Smoke tests drive the real, unbuilt HTML file over file:// — there is no
// dev server. Each spec computes the file URL from its own location.
module.exports = defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? "github" : "list",
  use: {
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
});
