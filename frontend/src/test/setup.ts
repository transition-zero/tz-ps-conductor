import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll } from "vitest";
import { registerGridModules } from "#/lib/data-grid";
import { configureGridForTests } from "#/lib/data-grid/testing";
import { server } from "./server";

// jsdom lacks these. The sidebar and next-themes read matchMedia, the resizable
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

beforeAll(async () => {
	await registerGridModules();
	server.listen({ onUnhandledRequest: "error" });
});

afterEach(() => {
	// Sonner keeps its toasts in a module-level store that outlives the Toaster.
	toast.dismiss();
	cleanup();
	server.resetHandlers();
	localStorage.clear();
	document.documentElement.className = "";
});

afterAll(() => {
	server.close();
});
