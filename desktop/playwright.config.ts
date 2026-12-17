import { defineConfig } from "@playwright/test";

const ci = Boolean(process.env.CI);

export default defineConfig({
	testDir: "./tests",
	outputDir: "./test-results",
	forbidOnly: ci,
	retries: ci ? 1 : 0,
	failOnFlakyTests: ci,
	reporter: [["list"], ["html", { open: "never" }]],
	use: {
		trace: ci ? "on-first-retry" : "retain-on-failure",
	},
	projects: [
		{
			name: "node",
			testMatch: [
				"supervisor.spec.ts",
				"settings.spec.ts",
				"config-document.spec.ts",
				"settings-apply.spec.ts",
				"settings-controller.spec.ts",
				"staged-tips.spec.ts",
				"payload.spec.ts",
				"desktop-log.spec.ts",
				"updates.spec.ts",
				"quitting.spec.ts",
				"preferences.spec.ts",
				"product-tips.spec.ts",
				"notifications.spec.ts",
				"nsis-guid.spec.ts",
				"gurobi.spec.ts",
				"welcome.spec.ts",
				"signed-build.spec.ts",
				"status-page.spec.ts",
				"third-party-notices.spec.ts",
			],
			fullyParallel: true,
			timeout: 30_000,
		},
		{
			// One app at a time: each starts a real backend, and a cold storage root
			// takes about 17 s to report listening.
			name: "app",
			testMatch: "app.spec.ts",
			workers: 1,
			timeout: 240_000,
			expect: { timeout: 120_000 },
		},
		{
			// Installs one packaged version and updates it to the next; desktop.yml runs it
			// on Windows and Linux.
			name: "update",
			testMatch: "update.spec.ts",
			workers: 1,
			timeout: 900_000,
		},
	],
});
