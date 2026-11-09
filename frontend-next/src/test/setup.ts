import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// shortcut: stands in for MSW's server until the SDK package brings MSW.
const server = { listen: (_options: { onUnhandledFrame: "error" }) => {} };

server.listen({ onUnhandledFrame: "error" });

// jsdom lacks these. The theme provider reads matchMedia, and Base UI popups observe
// sizes, scroll their active item into view and poll running animations.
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

afterEach(() => {
	cleanup();
	localStorage.clear();
	document.documentElement.className = "";
	document.documentElement.style.colorScheme = "";
});
