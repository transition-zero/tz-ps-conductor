import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const ci = Boolean(process.env.CI);
const api = "http://127.0.0.1:8765";
const url = "http://127.0.0.1:4173";
const warehouse = join(tmpdir(), "tz-ps-composer-next-e2e");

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
	},
	webServer: [
		{
			command: `rm -rf '${warehouse}' && uv run --no-sync tz-ps-conductor serve --no-open`,
			cwd: "../backend",
			env: {
				TZ_PS_CONDUCTOR_CONFIG: JSON.stringify({
					storage: { root_path: warehouse, warehouse_kind: "GIT" },
					http_server: { host: "127.0.0.1", port: 8765 },
					logging: { file: null },
				}),
				TZ_PS_CONDUCTOR_SEED: "0",
			},
			url: `${api}/api/capabilities`,
			timeout: 120_000,
		},
		{
			command: "vite preview --host 127.0.0.1 --port 4173 --strictPort",
			env: { VITE_API_PROXY_TARGET: api },
			url: `${url}/api/capabilities`,
		},
	],
});
