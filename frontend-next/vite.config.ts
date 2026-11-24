import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
// loadEnv comes from vite: vitest/config re-exports its type but not the value.
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

const config = defineConfig(({ mode }) => {
	// `.env*` files are not in process.env while the config itself is evaluated, so
	// they are read explicitly; otherwise a VITE_ variable would work from the shell
	// and be silently ignored from a file.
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
			// The heaviest grid tests take ~2s on a laptop and ~3x that on a CI runner,
			// past the 5s default.
			testTimeout: 15_000,
		},
	};
});

export default config;
