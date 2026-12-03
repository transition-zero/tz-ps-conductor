import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const ci = Boolean(process.env.CI);
const api = "http://127.0.0.1:8765";
const url = "http://127.0.0.1:4173";
// shortcut: the warehouse outlives the run and is wiped by the next one; clean it up
// after the run if a leftover folder ever matters.
const warehouse = join(tmpdir(), "tz-ps-conductor-next-e2e");

export default defineConfig({
	testDir: "./e2e",
	forbidOnly: ci,
	retries: ci ? 1 : 0,
	workers: 1,
	reporter: [["list"], ["html", { open: "never" }]],
	use: {
		...devices["Desktop Chrome"],
		baseURL: url,
		trace: "retain-on-failure",
		// Keeps the welcome dialog from opening over every page; welcome.spec.ts clears it.
		storageState: {
			cookies: [],
			origins: [
				{
					origin: url,
					localStorage: [{ name: "conductor.welcome-seen", value: "true" }],
				},
			],
		},
	},
	// shortcut: Playwright refuses a port that already answers, so a second run fails
	// rather than wiping a running warehouse, but only once the first backend answers.
	// A second run started in that window still wipes it; add a run lock outside the
	// warehouse if concurrent local runs ever matter.
	webServer: [
		{
			// --no-sync: a syncing `uv run` strips the dev group, and pre-commit with it,
			// from the main checkout's venv.
			command: `rm -rf '${warehouse}' && uv run --no-sync tz-ps-conductor serve --no-open`,
			cwd: "../backend",
			env: {
				TZ_PS_CONDUCTOR_CONFIG: JSON.stringify({
					storage: { root_path: warehouse, warehouse_kind: "GIT" },
					http_server: { host: "127.0.0.1", port: 8765 },
					logging: { file: null },
				}),
				// Off: the server writes a demo project into an empty storage root, and
				// every test here starts from no projects.
				TZ_PS_CONDUCTOR_SEED: "0",
			},
			url: `${api}/api/capabilities`,
			timeout: 120_000,
		},
		// `vite preview` serves the build, so `make e2e` builds first.
		{
			command: "vite preview --host 127.0.0.1 --port 4173 --strictPort",
			env: { VITE_API_PROXY_TARGET: api },
			url: `${url}/api/capabilities`,
		},
	],
});
