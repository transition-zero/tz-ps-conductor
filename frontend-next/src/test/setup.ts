import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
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

vi.hoisted(() => {
	Object.defineProperty(document, "fonts", { value: { forEach() {} } });
});

vi.mock("zustand", async () => ({
	...(await vi.importActual("zustand")),
	...(await import("@/test/zustand")),
}));

vi.mock("@vis.gl/react-maplibre", () => import("@/test/maplibre"));

beforeAll(() => {
	server.listen({ onUnhandledFrame: "error" });
});

afterAll(() => {
	server.close();
});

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
