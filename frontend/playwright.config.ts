import { defineConfig, devices } from "@playwright/test";

const ci = Boolean(process.env.CI);
// The browser of `make e2e-visual`: run in the pinned image, driven from here.
const remoteBrowser = process.env.E2E_BROWSER_WS_ENDPOINT;

export default defineConfig({
	testDir: "./e2e",
	// No platform in the path: Linux is the one platform baselines are taken on.
	snapshotPathTemplate: "{testDir}/__snapshots__/{testFilePath}/{arg}{ext}",
	outputDir: "./test-results",
	fullyParallel: true,
	forbidOnly: ci,
	retries: ci ? 1 : 0,
	failOnFlakyTests: ci,
	workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 2,
	timeout: 60_000,
	expect: {
		timeout: 10_000,
		toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: "disabled" },
	},
	reporter: [["list"], ["html", { open: "never" }]],
	use: {
		...devices["Desktop Chrome"],
		viewport: { width: 1440, height: 860 },
		timezoneId: "UTC",
		locale: "en-GB",
		contextOptions: { reducedMotion: "reduce" },
		trace: ci ? "on-first-retry" : "retain-on-failure",
		screenshot: "only-on-failure",
		connectOptions: remoteBrowser
			? { wsEndpoint: remoteBrowser, exposeNetwork: "<loopback>" }
			: undefined,
	},
	projects: [{ name: "chromium" }],
});
