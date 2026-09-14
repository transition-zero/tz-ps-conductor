import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";

import { tanstackRouter } from "@tanstack/router-plugin/vite";

import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { apiPathRoots } from "./src/sdk/spec";

const BACKEND_URL =
	process.env.VITE_API_PROXY_TARGET ?? "http://localhost:8080";

// The API is served from the same origin as the app, so in dev the backend's
// paths are proxied rather than called cross-origin — no CORS either side.
const proxy = Object.fromEntries(
	apiPathRoots("../contracts/openapi/core-api.yaml").map((root) => [
		root,
		{ target: BACKEND_URL, changeOrigin: true },
	]),
);

const config = defineConfig({
	resolve: { tsconfigPaths: true },
	server: { port: 3000, proxy },
	plugins: [
		devtools(),
		tailwindcss(),
		tanstackRouter({ target: "react", autoCodeSplitting: true }),
		viteReact(),
	],
	test: {
		environment: "jsdom",
		globals: true,
		setupFiles: ["./src/test/setup.ts"],
		exclude: ["node_modules/**", "dist/**"],
		coverage: {
			provider: "v8",
			include: ["src/**"],
			exclude: ["src/sdk/generated/**", "src/routeTree.gen.ts", "src/test/**"],
		},
	},
});

export default config;
