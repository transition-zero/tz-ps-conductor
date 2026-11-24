import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import { registerGridModules } from "@/components/data-grid";
import { configureGridForTests } from "@/components/data-grid/testing";
import { draftsSettled, forgetLoadedDrafts } from "@/features/drafts/store";
import {
	clearIndexedDb,
	installIndexedDb,
	releaseIndexedDbReads,
	releaseIndexedDbWrites,
} from "@/test/indexed-db";
import { resetMapDouble } from "@/test/maplibre";
import { server } from "@/test/server";
import "@/test/zustand";

// AG Grid injects no theme CSS where `document.fonts` is missing, as in jsdom, taking
// it for server rendering. It reads this when its module is first imported.
vi.hoisted(() => {
	Object.defineProperty(document, "fonts", { value: { forEach() {} } });
});

vi.mock("zustand", async () => ({
	...(await vi.importActual("zustand")),
	...(await import("@/test/zustand")),
}));

vi.mock("@vis.gl/react-maplibre", () => import("@/test/maplibre"));

// findBy and waitFor give up after 1s by default, which a loaded CI runner passes.
configure({ asyncUtilTimeout: 5000 });

beforeAll(() => {
	server.listen({ onUnhandledFrame: "error" });
});

afterAll(() => {
	server.close();
});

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

configureGridForTests();
installIndexedDb();

beforeAll(async () => {
	await registerGridModules();
});

afterEach(async () => {
	cleanup();
	resetMapDouble();
	server.resetHandlers();
	localStorage.clear();
	releaseIndexedDbReads();
	releaseIndexedDbWrites();
	await draftsSettled();
	clearIndexedDb();
	forgetLoadedDrafts();
	document.documentElement.className = "";
});
