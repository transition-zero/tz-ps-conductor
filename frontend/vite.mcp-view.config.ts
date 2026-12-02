// PROTOTYPE, not to merge: builds the MCP Apps view as one HTML file with no other file
// beside it, because an MCP client loads the view as one resource.
import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
	resolve: { tsconfigPaths: true },
	publicDir: false,
	plugins: [
		tailwindcss(),
		viteReact(),
		lingui({ macroTransform: true }),
		viteSingleFile(),
	],
	build: {
		outDir: "dist-mcp-view",
		emptyOutDir: true,
		rollupOptions: { input: "mcp-chart.html" },
	},
});
