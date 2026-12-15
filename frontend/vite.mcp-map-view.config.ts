import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import { thirdPartyNotices } from "./scripts/third-party-notices.ts";

// The id that features/map/map-canvas.tsx imports MapLibre's worker by.
const WORKER_URL = "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
const WORKER_BLOB = "\0mcp-map-maplibre-worker";

// The view is one HTML file, so MapLibre's worker cannot be a file of its own: the
// worker's source goes into the bundle as text, and loads from a blob URL.
function loadWorkerFromBlob(): Plugin {
	return {
		name: "mcp-map-load-worker-from-blob",
		enforce: "pre",
		resolveId(id) {
			return id === WORKER_URL ? WORKER_BLOB : undefined;
		},
		load(id) {
			if (id !== WORKER_BLOB) return undefined;
			return [
				'import source from "maplibre-gl/dist/maplibre-gl-worker.mjs?raw";',
				'export default URL.createObjectURL(new Blob([source], { type: "text/javascript" }));',
			].join("\n");
		},
	};
}

// As vite.mcp-view.config.ts builds the chart view: one HTML file, added to the
// frontend's own output, where tz_ps_app looks for mcp-map.html.
export default defineConfig({
	resolve: { tsconfigPaths: true },
	publicDir: false,
	plugins: [
		loadWorkerFromBlob(),
		tailwindcss(),
		viteReact(),
		lingui({ macroTransform: true }),
		viteSingleFile(),
		thirdPartyNotices("MCP_MAP_THIRD_PARTY_NOTICES.txt"),
	],
	build: {
		outDir: "dist",
		emptyOutDir: false,
		rollupOptions: { input: "mcp-map.html" },
	},
});
