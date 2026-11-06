import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./server";

// jsdom lacks these. The theme provider reads matchMedia, Base UI popups observe
// sizes and scroll their active item into view, and Base UI's ScrollArea polls
// running animations.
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

beforeAll(() => {
	server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
	cleanup();
	server.resetHandlers();
	localStorage.clear();
	document.documentElement.className = "";
});

afterAll(() => {
	server.close();
});
