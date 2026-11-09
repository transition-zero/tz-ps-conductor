import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
// loadEnv comes from vite: vitest/config re-exports its type but not the value.
import { loadEnv, type ProxyOptions } from "vite";
import { defineConfig } from "vitest/config";

// `.env*` files are not in process.env while the config itself is evaluated, so
// they are read explicitly; otherwise VITE_API_PROXY_TARGET would work from the
// shell and be silently ignored from a file.
function apiProxy(mode: string): Record<string, ProxyOptions> {
	const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };
	const target = env.VITE_API_PROXY_TARGET ?? "http://localhost:8080";

	return { "/api": { target, changeOrigin: true } };
}

const config = defineConfig(({ mode }) => ({
	resolve: { tsconfigPaths: true },
	server: { port: 5173, proxy: apiProxy(mode) },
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
}));

export default config;
