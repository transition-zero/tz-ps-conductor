import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

const config = defineConfig(({ mode }) => {
	const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };

	return {
		base: env.VITE_BASE_PATH ?? "/",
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
			tailwindcss(),
			tanstackRouter({ target: "react", autoCodeSplitting: true }),
			viteReact(),
			lingui({ macroTransform: true }),
		],
		test: {
			environment: "jsdom",
			setupFiles: ["./src/test/setup.ts"],
			exclude: ["node_modules/**", "dist/**", "e2e/**"],
		},
	};
});

export default config;
