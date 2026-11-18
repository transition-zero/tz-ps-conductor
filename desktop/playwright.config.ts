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
				"payload.spec.ts",
				"updates.spec.ts",
				"preferences.spec.ts",
				"product-tips.spec.ts",
				"user-data.spec.ts",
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
			// Installs one packaged version and updates it to the next, and on Windows
			// installs the app over the old TZ Power System Composer; desktop.yml runs it on
			// Windows and Linux.
			name: "update",
			testMatch: ["update.spec.ts", "upgrade.spec.ts"],
			workers: 1,
			timeout: 1_800_000,
		},
	],
});
