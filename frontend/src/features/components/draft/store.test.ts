import { afterEach, expect, test, vi } from "vitest";
import { component } from "#/test/fixtures";
import { editField, emptyDraft } from "./draft";
import { readDraft, subscribeDrafts, writeDraft } from "./store";

const CCGT = component("Generator", "ES1-ccgt", { p_nom: 3300 });
const edited = editField(
	emptyDraft("v-8"),
	{ type: "generators", name: "ES1-ccgt" },
	"p_nom",
	3450,
	CCGT,
);

afterEach(() => {
	vi.restoreAllMocks();
});

test("a draft is kept under the network's key and read back as it was", () => {
	// Act
	writeDraft("Iberia 2035", "iberia-base", edited);

	// Assert
	expect(
		JSON.parse(
			localStorage.getItem("composer.draft.Iberia 2035/iberia-base") ?? "",
		),
	).toEqual(edited);
	expect(readDraft("Iberia 2035", "iberia-base")).toEqual(edited);
	expect(readDraft("Iberia 2035", "other")).toBeUndefined();
});

test("reading twice gives the same object until the draft changes", () => {
	// Arrange
	writeDraft("p", "n", edited);

	// Act
	const first = readDraft("p", "n");
	const second = readDraft("p", "n");

	// Assert
	expect(second).toBe(first);
});

test("an empty draft, or none, clears the key", () => {
	// Arrange
	writeDraft("p", "n", edited);

	// Act
	writeDraft("p", "n", emptyDraft("v-8"));

	// Assert
	expect(localStorage.getItem("composer.draft.p/n")).toBeNull();
	expect(readDraft("p", "n")).toBeUndefined();
});

test("a stored value that is not a draft reads as none", () => {
	// Arrange
	localStorage.setItem("composer.draft.p/n", '{"entries": 3}');
	localStorage.setItem("composer.draft.p/m", "not json");
	localStorage.setItem(
		"composer.draft.p/o",
		'{"baseVersion": "v-1", "entries": [{"op": "rename", "type": "buses", "name": "b"}]}',
	);

	// Act
	const drafts = ["n", "m", "o"].map((network) => readDraft("p", network));

	// Assert
	expect(drafts).toEqual([undefined, undefined, undefined]);
});

test.each([
	["a create without a body", { op: "create" }],
	["an update without a patch", { op: "update", before: {} }],
	["an update without its before-values", { op: "update", patch: {} }],
	["a delete without a cascade flag", { op: "delete", referrers: [] }],
	["a delete without referrers", { op: "delete", cascade: true }],
	[
		"a delete with a referrer that is not a key",
		{ op: "delete", cascade: true, referrers: [{ type: "links" }] },
	],
])("a stored draft holding %s reads as none", (_, fields) => {
	// Arrange
	localStorage.setItem(
		"composer.draft.p/n",
		JSON.stringify({
			baseVersion: "v-1",
			entries: [{ type: "buses", name: "b", ...fields }],
		}),
	);

	// Act
	const draft = readDraft("p", "n");

	// Assert
	expect(draft).toBeUndefined();
});

test("a write tells every subscriber", () => {
	// Arrange
	const listener = vi.fn();
	const unsubscribe = subscribeDrafts(listener);

	// Act
	writeDraft("p", "n", edited);
	unsubscribe();
	writeDraft("p", "n", undefined);

	// Assert
	expect(listener).toHaveBeenCalledTimes(1);
});

test("storage that throws keeps the draft in memory for the page's life", () => {
	// Arrange
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new DOMException("denied", "SecurityError");
	});
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new DOMException("full", "QuotaExceededError");
	});
	vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
		throw new DOMException("denied", "SecurityError");
	});

	// Act
	writeDraft("blocked", "n", edited);
	const kept = readDraft("blocked", "n");
	writeDraft("blocked", "n", undefined);

	// Assert
	expect(kept).toEqual(edited);
	expect(readDraft("blocked", "n")).toBeUndefined();
});
