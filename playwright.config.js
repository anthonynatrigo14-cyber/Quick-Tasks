const path = require("node:path");
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(__dirname, ".playwright-browsers");
const { defineConfig } = require("@playwright/test");

module.exports = defineConfig({
    testDir: "./e2e",
    fullyParallel: false,
    workers: 1,
    reporter: "list",
    use: {
        browserName: "chromium",
        headless: true,
        trace: "retain-on-failure"
    }
});
