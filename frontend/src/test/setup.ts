import { File as NodeFile } from "node:buffer";
import { createRequire } from "node:module";
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { toast } from "sonner";
import { afterAll, afterEach, beforeAll } from "vitest";
import {
	draftsSettled,
	forgetLoadedDrafts,
} from "#/features/components/draft/store";
import { forgetFolderImports } from "#/features/networks/folder-imports";
import { closeImportFailure } from "#/features/networks/import-failure-opener";
import { closeImportNetworks } from "#/features/networks/import-networks-opener";
import { registerGridModules } from "#/lib/data-grid";
import { configureGridForTests } from "#/lib/data-grid/testing";
import { forgetDrawnPaths, installCanvas } from "./canvas";
import {
	clearIndexedDb,
	installIndexedDb,
	releaseIndexedDbWrites,
} from "./indexed-db";
import { server } from "./server";

// jsdom lacks these. The sidebar and the theme provider read matchMedia, the resizable
// panels and Base UI popups observe sizes, cmdk scrolls its active item into view,
// Base UI's ScrollArea polls running animations, and sonner captures the pointer on a
// toast it lets the user swipe away.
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
Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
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
// Node's FormData writes jsdom's Blob as "[object Blob]", and a Node Blob must not be
// assigned to the global, where Vitest's jsdom layer then misreads it. So a jsdom Blob
// is converted on append, reading its bytes from jsdom's internals as Vitest does.
const { implForWrapper } = createRequire(import.meta.url)(
	"jsdom/lib/generated/idl/utils.js",
) as { implForWrapper: (blob: Blob) => { _bytes: Uint8Array } };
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
			new NodeFile([bytes], "blob", { type: value.type }) as unknown as Blob,
			...rest,
		);
	}
	return nodeAppend.apply(this, args as Parameters<typeof nodeAppend>);
};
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
	server.listen({ onUnhandledFrame: "error" });
});

afterEach(async () => {
	delete window.userpilot;
	// Sonner keeps its toasts in a module-level store that outlives the Toaster.
	toast.dismiss();
	cleanup();
	forgetDrawnPaths();
	server.resetHandlers();
	localStorage.clear();
	releaseIndexedDbWrites();
	await draftsSettled();
	clearIndexedDb();
	forgetLoadedDrafts();
	// Before the close, which would otherwise send a running import to a toast.
	forgetFolderImports();
	closeImportNetworks();
	closeImportFailure();
	document.documentElement.className = "";
});

afterAll(() => {
	server.close();
});
