import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { registerGridModules as registerToolkitGridModules } from "@transitionzero/ui/data-grid";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll } from "vitest";
import { forgetUnstoredDrafts } from "#/features/components/draft/store";
import { forgetFolderImports } from "#/features/networks/folder-imports";
import { closeImportNetworks } from "#/features/networks/import-networks-opener";
import { forgetLoadedSeriesDrafts } from "#/features/series/series-draft-store";
import { registerGridModules } from "#/lib/data-grid";
import { configureGridForTests } from "#/lib/data-grid/testing";
import { forgetDrawnPaths, installCanvas } from "./canvas";
import { clearIndexedDb, installIndexedDb } from "./indexed-db";
import { server } from "./server";

// jsdom lacks these. The sidebar and the theme provider read matchMedia, the resizable
// panels and Base UI popups observe sizes, cmdk scrolls its active item into view,
// and Base UI's ScrollArea polls running animations.
window.matchMedia ??= (query: string) =>
	({
		matches: false,
		media: query,
		onchange: null,
		addListener: () => {},
		removeListener: () => {},
		addEventListener: () => {},
		removeEventListener: () => {},
		dispatchEvent: () => false,
	}) as MediaQueryList;
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.getAnimations ??= () => [];
// jsdom defines scrollTo but only to report it is not implemented; the router
// calls it on every navigation.
window.scrollTo = () => {};
// Node's fetch cannot send jsdom's FormData, so a multipart upload never reached
// MSW. Node's own, taken from a Response since jsdom shadows the global, sends a
// File from `node:buffer`; jsdom's FormData would turn that into "[object File]".
globalThis.FormData = (
	await new Response("", {
		headers: { "content-type": "application/x-www-form-urlencoded" },
	}).formData()
).constructor as typeof FormData;
// jsdom measures every element as zero, so every pointer lands on the shell's resize
// handle, which preventDefaults the pointerdown a Base UI menu opens on. Moving the
// handles' boxes away from the origin keeps pointers off them.
const measuredRect = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function () {
	if (this.getAttribute("role") === "separator") {
		return new DOMRect(-1e4, -1e4, 1, 1);
	}
	return measuredRect.call(this);
};

configureGridForTests();
installIndexedDb();
installCanvas();

beforeAll(async () => {
	await registerGridModules();
	await registerToolkitGridModules();
	server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
	// Sonner keeps its toasts in a module-level store that outlives the Toaster.
	toast.dismiss();
	cleanup();
	forgetDrawnPaths();
	server.resetHandlers();
	localStorage.clear();
	clearIndexedDb();
	forgetLoadedSeriesDrafts();
	forgetUnstoredDrafts();
	// Before the close, which would otherwise send a running import to a toast.
	forgetFolderImports();
	closeImportNetworks();
	document.documentElement.className = "";
});

afterAll(() => {
	server.close();
});
