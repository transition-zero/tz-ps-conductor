import { waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { editField, emptyDraft } from "@/features/drafts/draft";
import {
	DRAFT_STORE,
	DRAFT_VALUE_CAP,
	draftsSettled,
	loadDraft,
	readDraft,
	readDraftRecord,
	subscribeDrafts,
	updateDraft,
	writeDraft,
} from "@/features/drafts/store";
import "@/i18n";
import {
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import { toast } from "@/ui/toast";

const G1 = { type: "generators", name: "g1" };
const G2 = { type: "generators", name: "g2" };
const edited = editField(emptyDraft("v7"), G1, "p_nom", 20, undefined);
const SERIES = { generators: { p_max_pu: { g1: { "0": "0.5" } } } };

afterEach(() => {
	vi.restoreAllMocks();
});

function tellThisTab() {
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage("p/n");
	other.close();
}

const warnings = (add: { mock: { calls: { type?: string }[][] } }) =>
	add.mock.calls.filter(([options]) => options?.type === "warning");

test("a draft another tab writes reaches this one", async () => {
	// Arrange
	await loadDraft("p", "n");
	const listener = vi.fn();
	const unsubscribe = subscribeDrafts(listener);

	// Act
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: edited.entries,
		series: {},
		stamp: "another tab",
	});
	tellThisTab();

	// Assert
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));
	expect(listener).toHaveBeenCalled();
	unsubscribe();
});

test("a write after another tab's unannounced write keeps both", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	const theirs = editField(edited, G2, "p_nom", 6, undefined);
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: theirs.entries,
		series: SERIES,
		stamp: "another tab",
	});

	// Act
	updateDraft("p", "n", "v7", (draft) =>
		editField(draft, { type: "generators", name: "g3" }, "p_nom", 9, undefined),
	);
	await draftsSettled();

	// Assert
	const stored = storedInIndexedDb("conductor", DRAFT_STORE, "p/n");
	expect(stored).toMatchObject({
		series: SERIES,
		entries: [
			...theirs.entries,
			expect.objectContaining({ name: "g3", patch: { p_nom: 9 } }),
		],
	});
	expect(readDraftRecord("p", "n")).toMatchObject({
		series: SERIES,
		entries: (stored as { entries: unknown[] }).entries,
	});
});

test("a write the browser refuses keeps the draft in the tab and warns once", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	await loadDraft("p", "n");
	refuseIndexedDbWrites();

	// Act
	writeDraft("p", "n", edited);
	await draftsSettled();
	writeDraft("p", "n", editField(edited, G2, "p_nom", 6, undefined));
	await draftsSettled();

	// Assert
	expect(warnings(add)).toEqual([
		[
			expect.objectContaining({
				title: "This browser would not store your draft.",
			}),
		],
	]);
	expect(readDraft("p", "n")?.entries).toHaveLength(2);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toBeUndefined();
});

test("a stored record that is not a draft reads as none", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v1",
		entries: [{ op: "rename", type: "buses", name: "b" }],
		series: {},
	});
	storeInIndexedDb("conductor", DRAFT_STORE, "p/m", { entries: 3 });

	// Act
	await loadDraft("p", "n");
	await loadDraft("p", "m");

	// Assert
	expect([readDraftRecord("p", "n"), readDraftRecord("p", "m")]).toEqual([
		undefined,
		undefined,
	]);
});

test("a write made before the stored draft is read keeps what was stored", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: SERIES,
	});

	// Act
	updateDraft("p", "n", "v7", () => edited);
	await draftsSettled();

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
	expect(readDraftRecord("p", "n")?.series).toEqual(SERIES);
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "p/n")).toMatchObject({
		entries: edited.entries,
		series: SERIES,
	});
});

test("a draft over the cap of values warns once", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries: [],
		series: {},
		values: {
			generators: {
				p_max_pu: { g1: new Float64Array(DRAFT_VALUE_CAP + 1) },
			},
		},
	});
	await loadDraft("p", "n");

	// Act
	writeDraft("p", "n", edited);
	writeDraft("p", "n", editField(edited, G2, "p_nom", 6, undefined));
	await draftsSettled();

	// Assert
	expect(warnings(add)).toEqual([
		[
			expect.objectContaining({
				title: "This draft holds over 2,000,000 values.",
			}),
		],
	]);
});
