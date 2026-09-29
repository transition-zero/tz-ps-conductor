import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";

import { tanstackRouter } from "@tanstack/router-plugin/vite";

import viteReact from "@vitejs/plugin-react";
// loadEnv comes from vite: vitest/config re-exports its type but not the value.
import { loadEnv, type ProxyOptions } from "vite";
import { defineConfig } from "vitest/config";
import { apiPathRoots } from "./src/sdk/spec.ts";

// `.env*` files are not in process.env while the config itself is evaluated, so
// they are read explicitly — otherwise VITE_API_PROXY_TARGET would work from the
// shell and be silently ignored from a file.
//
// The API is served from the same origin as the app, so in dev the backend's
// paths are proxied rather than called cross-origin — no CORS either side.
function apiProxy(mode: string): Record<string, ProxyOptions> {
	const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };
	const target = env.VITE_API_PROXY_TARGET ?? "http://localhost:8080";

	return Object.fromEntries(
		apiPathRoots("../contracts/openapi/core-api.yaml").map((root) => [
			root,
			{
				target,
				changeOrigin: true,
				// The app's pages share these prefixes (/projects/...), so a page
				// load or refresh asks for HTML and must get the app, not the API.
				bypass: (req) =>
					req.headers.accept?.includes("text/html") ? "/index.html" : undefined,
			},
		]),
	);
}

const config = defineConfig(({ mode }) => ({
	resolve: { tsconfigPaths: true },
	server: { port: 3000, proxy: apiProxy(mode) },
	plugins: [
		devtools(),
		tailwindcss(),
		tanstackRouter({ target: "react", autoCodeSplitting: true }),
		viteReact(),
	],
	test: {
		environment: "jsdom",
		// Dates render in the local zone, so a fixture's day depends on the machine's.
		env: { TZ: "UTC" },
		globals: true,
		setupFiles: ["./src/test/setup.ts"],
		exclude: ["node_modules/**", "dist/**"],
		coverage: {
			provider: "v8",
			include: ["src/**"],
			exclude: ["src/sdk/generated/**", "src/routeTree.gen.ts", "src/test/**"],
		},
	},
}));

export default config;
