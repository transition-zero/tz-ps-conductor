import { http, passthrough } from "msw";
import { setupWorker } from "msw/browser";
import { buildDemoHandlers } from "@/test/demo/handlers";

// The demo's entry point, which vite.config.ts puts in place of src/main.tsx when
// VITE_WORKFLOW_DEMO is true: the worker starts before the app makes its first request.
const API = import.meta.env.VITE_API_BASE_URL ?? "/api";

// The generated handlers match `*/projects/:project`, which a module such as
// /src/features/projects/project-page.tsx matches too, so all but the API goes past.
const worker = setupWorker(
	http.all("*", ({ request }) =>
		new URL(request.url).pathname.startsWith(`${API}/`)
			? undefined
			: passthrough(),
	),
	...buildDemoHandlers(),
);
await worker.start({
	onUnhandledFrame: "bypass",
	quiet: true,
	serviceWorker: { url: `${import.meta.env.BASE_URL}mockServiceWorker.js` },
});
await import("@/main");
