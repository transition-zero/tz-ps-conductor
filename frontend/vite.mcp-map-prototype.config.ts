import { lingui } from "@lingui/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// PROTOTYPE, delete me. Run: pnpm exec vite build --config vite.mcp-map-prototype.config.ts
// The view is one HTML file, so MapLibre's worker cannot be a file of its own: the
// worker's source goes into the bundle as text, and loads from a blob URL.
const WORKER_URL = "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
const WORKER_BLOB = "\0prototype-maplibre-worker";

function loadWorkerFromBlob(): Plugin {
	return {
		name: "prototype-load-worker-from-blob",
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

export default defineConfig({
	resolve: { tsconfigPaths: true },
	publicDir: false,
	plugins: [
		loadWorkerFromBlob(),
		tailwindcss(),
		viteReact(),
		lingui({ macroTransform: true }),
		viteSingleFile(),
	],
	build: {
		outDir: "../.context/mcp-map-prototype",
		emptyOutDir: false,
		rollupOptions: { input: "mcp-map-prototype.html" },
	},
});
