import { defineConfig } from "@playwright/test";

/**
 * The end-to-end test (`pnpm --filter @vector/editor e2e`, not part of `pnpm test`): the system's
 * Chromium against a server on a free port and a temp folder. No Playwright browser is downloaded.
 */
export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.e2e\.ts$/,
  timeout: 120_000,
  workers: 1,
  reporter: "list",
  use: {
    browserName: "chromium",
    launchOptions: { executablePath: "/usr/bin/chromium" },
    viewport: { width: 1440, height: 900 },
  },
});
