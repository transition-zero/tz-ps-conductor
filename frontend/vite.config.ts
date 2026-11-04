import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

import viteReact from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
// loadEnv comes from vite: vitest/config re-exports its type but not the value.
import { loadEnv, type ProxyOptions } from "vite";
import {
	defineConfig,
	type TestProjectInlineConfiguration,
} from "vitest/config";

// `.env*` files are not in process.env while the config itself is evaluated, so
// they are read explicitly — otherwise VITE_API_PROXY_TARGET would work from the
// shell and be silently ignored from a file.
//
// The API is served from the same origin as the app, so in dev the backend's
// paths are proxied rather than called cross-origin — no CORS either side.
function apiProxy(mode: string): Record<string, ProxyOptions> {
	const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };
	const target = env.VITE_API_PROXY_TARGET ?? "http://localhost:8080";

	return { "/api": { target, changeOrigin: true } };
}

function storybook(theme: "light" | "dark"): TestProjectInlineConfiguration {
	return {
		extends: "./.storybook/vite.config.ts",
		plugins: [storybookTest({ initialGlobals: { theme } })],
		test: {
			name: `storybook-${theme}`,
			// After the unit project, which sets its own maxWorkers, so the two never share CPU.
			sequence: { groupOrder: 1 },
			browser: {
				enabled: true,
				headless: true,
				provider: playwright(),
				instances: [{ browser: "chromium" }],
			},
		},
	};
}

const config = defineConfig(({ mode }) => ({
	base: loadEnv(mode, process.cwd(), "VITE_").VITE_BASE_PATH ?? "/",
	resolve: { tsconfigPaths: true },
	server: { port: 3000, proxy: apiProxy(mode) },
	plugins: [
		devtools(),
		tailwindcss(),
		tanstackRouter({ target: "react", autoCodeSplitting: true }),
		viteReact(),
	],
	build: {
		rolldownOptions: {
			output: {
				codeSplitting: {
					// ag-grid changes rarely, so it gets its own chunk and stays cached across app deploys. It still loads on first visit.
					groups: [
						{ name: "ag-grid", test: /node_modules[\\/]ag-grid-/ },
						{
							name: "antlr",
							test: /node_modules[\\/]antlr4(ng|-c3)[\\/]|src[\\/]lib[\\/]expressions[\\/]generated[\\/]/,
						},
					],
				},
			},
		},
	},
	test: {
		environment: "jsdom",
		// Dates render in the local zone, so a fixture's day depends on the machine's.
		env: { TZ: "UTC" },
		globals: true,
		setupFiles: ["./src/test/setup.ts"],
		// A worker per core starves the grid and dialog tests of CPU when another suite
		// runs beside them, and they then pass their 5-second limit.
		maxWorkers: "50%",
		exclude: ["node_modules/**", "dist/**", "e2e/**"],
		projects: [
			{ extends: true, test: { name: "unit" } },
			storybook("light"),
			storybook("dark"),
		],
		coverage: {
			provider: "v8",
			include: ["src/**"],
			exclude: [
				"src/sdk/generated/**",
				"src/lib/expressions/generated/**",
				"src/routeTree.gen.ts",
				"src/test/**",
			],
		},
	},
}));

export default config;
