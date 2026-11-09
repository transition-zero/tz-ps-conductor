import { defineConfig, devices } from "@playwright/test";

const ci = Boolean(process.env.CI);
const url = "http://127.0.0.1:4173";

export default defineConfig({
	testDir: "./e2e",
	outputDir: "./test-results",
	forbidOnly: ci,
	retries: ci ? 1 : 0,
	reporter: [["list"], ["html", { open: "never" }]],
	use: {
		...devices["Desktop Chrome"],
		baseURL: url,
		trace: "retain-on-failure",
	},
	// `vite preview` serves the build, so `make e2e` builds first.
	webServer: {
		command:
			"node e2e/support/serve.ts --host 127.0.0.1 --port 4173 --strictPort",
		url: `${url}/api/capabilities`,
		// Above server.ts's 60 s, so its error, with the backend's log, is the one shown.
		timeout: 120_000,
		gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
	},
});
