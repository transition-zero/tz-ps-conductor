import { File as NodeFile } from "node:buffer";
import { createRequire } from "node:module";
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

// Node's fetch cannot send jsdom's FormData, so a multipart upload never reaches MSW.
// Node's own, taken from a Response since jsdom shadows the global, sends a File from
// `node:buffer`; jsdom's FormData would turn that into "[object File]".
globalThis.FormData = (
	await new Response("", {
		headers: { "content-type": "application/x-www-form-urlencoded" },
	}).formData()
).constructor as typeof FormData;
// Node's FormData writes jsdom's Blob as "[object Blob]", and a Node Blob must not be
// assigned to the global, where Vitest's jsdom layer then misreads it. So a jsdom Blob
// is converted on append, reading its bytes from jsdom's internals as Vitest does.
const { implForWrapper } = createRequire(import.meta.url)(
	"jsdom/lib/generated/idl/utils.js",
) as { implForWrapper: (blob: Blob) => { _bytes: Uint8Array<ArrayBuffer> } };
const nodeAppend = FormData.prototype.append;
FormData.prototype.append = function append(
	this: FormData,
	...args: [string, string | Blob, string?]
) {
	const [name, value, ...rest] = args;
	if (value instanceof window.Blob) {
		const bytes = implForWrapper(value)._bytes;
		return nodeAppend.call(
			this,
			name,
			new NodeFile(
				[bytes],
				value instanceof window.File ? value.name : "blob",
				{ type: value.type },
			) as unknown as Blob,
			...rest,
		);
	}
	return nodeAppend.apply(this, args as Parameters<typeof nodeAppend>);
};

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
	server.resetHandlers();
	localStorage.clear();
	releaseIndexedDbReads();
	releaseIndexedDbWrites();
	await draftsSettled();
	clearIndexedDb();
	forgetLoadedDrafts();
	document.documentElement.className = "";
});
