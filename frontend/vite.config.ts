import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
// loadEnv comes from vite: vitest/config re-exports its type but not the value.
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import { thirdPartyNotices } from "./scripts/third-party-notices.ts";

const config = defineConfig(({ mode }) => {
	// `.env*` files are not in process.env while the config itself is evaluated, so
	// they are read explicitly; otherwise a VITE_ variable would work from the shell
	// and be silently ignored from a file.
	const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };
	// The workflow demo runs the app against a mock server in the browser: its entry
	// starts the worker, then imports src/main.tsx.
	const isDemo = env.VITE_WORKFLOW_DEMO === "true";

	return {
		base: env.VITE_BASE_PATH ?? "/",
		publicDir: isDemo ? "demo-public" : "public",
		resolve: { tsconfigPaths: true },
		server: {
			port: 5173,
			proxy: {
				"/api": {
					target: env.VITE_API_PROXY_TARGET ?? "http://localhost:8080",
					changeOrigin: true,
				},
			},
		},
		plugins: [
			{
				name: "workflow-demo-entry",
				transformIndexHtml: (html: string) =>
					isDemo
						? html.replace("/src/main.tsx", "/src/test/demo/main.ts")
						: html,
			},
			tailwindcss(),
			tanstackRouter({ target: "react", autoCodeSplitting: true }),
			viteReact(),
			lingui({ macroTransform: true }),
			thirdPartyNotices(),
		],
		test: {
			environment: "jsdom",
			setupFiles: ["./src/test/setup.ts"],
			exclude: ["node_modules/**", "dist/**", "e2e/**"],
			// Vitest's default leaves one core idle, which on a two-core CI runner runs
			// every file in turn. The screen tests are CPU-bound and take a few seconds
			// each on such a runner, and a test cut off at 5 s keeps running and slows
			// the tests after it past 5 s as well.
			maxWorkers: "100%",
			testTimeout: 15_000,
		},
	};
});

export default config;
