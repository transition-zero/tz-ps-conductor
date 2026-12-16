import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { thirdPartyNotices } from "./scripts/third-party-notices.ts";

// An MCP client loads the view as one resource, so the build is one HTML file that
// names no other file. It runs after the frontend's own build and adds to its output,
// where tz_ps_app looks for mcp-chart.html.
export default defineConfig({
	resolve: { tsconfigPaths: true },
	publicDir: false,
	plugins: [
		tailwindcss(),
		viteReact(),
		lingui({ macroTransform: true }),
		viteSingleFile(),
		thirdPartyNotices("MCP_CHART_THIRD_PARTY_NOTICES.txt"),
	],
	build: {
		outDir: "dist",
		emptyOutDir: false,
		rollupOptions: { input: "mcp-chart.html" },
	},
});
