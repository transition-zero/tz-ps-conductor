import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, vi } from "vitest";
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
// it for server rendering. It reads this when its module is first imported. jsdom
// resolves every computed style against those 190 KB of rules, half a grid test's
// time, so only a file that asserts on the theme's own CSS is listed here.
vi.hoisted(() => {
	const themed = ["data-grid.test.tsx", "constraint-results.test.tsx"];
	const { testPath = "" } = expect.getState();
	if (themed.some((file) => testPath.endsWith(`/${file}`))) {
		Object.defineProperty(document, "fonts", { value: { forEach() {} } });
	}
});

vi.mock("zustand", async () => ({
	...(await vi.importActual("zustand")),
	...(await import("@/test/zustand")),
}));

vi.mock("@vis.gl/react-maplibre", () => import("@/test/maplibre"));

// Many tests clear localStorage, and with it the flag that keeps the welcome dialog
// from opening over the page they render. Its own test unmocks it.
vi.mock("@/features/welcome/welcome-dialog", () => ({
	WelcomeDialog: () => null,
}));

// Taken before any test can fake timers, or a fake one would hold this hook.
const { setImmediate: nextTurn } = globalThis;

const unhandled: { test: string | undefined; request: string }[] = [];

function failOnUnhandled(running: string | undefined) {
	const requests = unhandled
		.splice(0)
		.map(({ test, request }) =>
			test === running ? request : `${request} (from "${test}")`,
		);
	if (requests.length > 0) {
		throw new Error(
			`No handler answered: ${[...new Set(requests)].join(", ")}`,
		);
	}
}

beforeAll(() => {
	server.listen({ onUnhandledFrame: "error" });
	server.events.on("request:unhandled", ({ request }) => {
		const url = new URL(request.url);
		unhandled.push({
			test: expect.getState().currentTestName,
			request: `${request.method} ${url.pathname}${url.search}`,
		});
	});
});

afterAll(() => {
	server.close();
	failOnUnhandled(undefined);
});

// jsdom lacks these. The theme provider reads matchMedia, and Base UI popups observe
// sizes, scroll their active item into view and poll running animations; the rich
// text editor measures its selection to scroll it into view.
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
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
// jsdom defines scrollTo but only to report it is not implemented; the router
// calls it on every navigation.
window.scrollTo = () => {};

// A loaded CI runner outlasts the 1s default.
configure({ asyncUtilTimeout: 5000 });
configureGridForTests();
installIndexedDb();

beforeAll(async () => {
	await registerGridModules();
});

afterEach(async () => {
	// MSW looks for a handler a turn after a request starts, and reports it unhandled
	// against whichever test is running then.
	await new Promise((resolve) => nextTurn(resolve));
	delete window.userpilot;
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
	failOnUnhandled(expect.getState().currentTestName);
});
