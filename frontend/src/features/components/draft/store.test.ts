import { waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { axisFingerprint, withEdits } from "#/features/series/series-draft";
import { component } from "#/test/fixtures";
import {
	clearIndexedDb,
	indexedDbReads,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "#/test/indexed-db";
import {
	createComponent,
	deleteComponent,
	editField,
	emptyDraft,
	renameComponent,
	restoreComponent,
	revertEntry,
} from "./draft";
import { seriesAfterBatch } from "./record";
import {
	clearSaved,
	DRAFT_VALUE_CAP,
	draftsSettled,
	forgetLoadedDrafts,
	loadDraft,
	readDraft,
	readDraftRecord,
	readSeriesDraft,
	subscribeDrafts,
	updateDraft,
	writeDraft,
	writeDraftRecord,
	writeSeriesDraft,
} from "./store";

const CCGT = component("Generator", "ES1-ccgt", { p_nom: 3300 });
const CCGT_KEY = { type: "generators", name: "ES1-ccgt" };
const edited = editField(emptyDraft("v-8"), CCGT_KEY, "p_nom", 3450, CCGT);
const SOLAR_CELLS = {
	baseVersion: "v-8",
	changes: { generators: { p_max_pu: { "ES1-solar": { "0": "0.5" } } } },
};

afterEach(() => {
	vi.restoreAllMocks();
});

async function reload() {
	await draftsSettled();
	forgetLoadedDrafts();
	await loadDraft("p", "n");
}

test("a draft with components and series survives a reload", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	writeSeriesDraft("p", "n", SOLAR_CELLS);

	// Act
	await reload();

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
	expect(readSeriesDraft("p", "n")?.draft).toEqual(SOLAR_CELLS);
	expect(readDraft("p", "other")).toBeUndefined();
});

test("a whole series survives a reload as numbers", async () => {
	// Arrange
	await loadDraft("p", "n");
	const values = new Float64Array([0.1, Number.NaN, 0.3]);
	writeSeriesDraft("p", "n", {
		baseVersion: "v-8",
		changes: {},
		values: { generators: { p_max_pu: { "ES1-solar": values } } },
	});

	// Act
	await reload();

	// Assert
	const kept = readSeriesDraft("p", "n")?.draft?.values?.generators?.p_max_pu;
	expect(Object.prototype.toString.call(kept?.["ES1-solar"])).toBe(
		"[object Float64Array]",
	);
	expect([...(kept?.["ES1-solar"] ?? [])]).toEqual([0.1, Number.NaN, 0.3]);
});

test("a series write leaves the component part the same object, and the other way round", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	writeSeriesDraft("p", "n", SOLAR_CELLS);
	const components = readDraft("p", "n");
	const series = readSeriesDraft("p", "n");

	// Act
	writeSeriesDraft(
		"p",
		"n",
		withEdits(
			SOLAR_CELLS,
			{ version: "v-8", axis: axisFingerprint([]) },
			"generators",
			"p_max_pu",
			[{ component: "ES1-solar", index: 1, text: "0.6" }],
		),
	);
	const afterSeries = readDraft("p", "n");
	writeDraft("p", "n", editField(edited, CCGT_KEY, "p_nom", 3500, CCGT));

	// Assert
	expect(afterSeries).toBe(components);
	expect(readSeriesDraft("p", "n")).not.toBe(series);
	expect(readSeriesDraft("p", "n")?.draft?.changes).toEqual({
		generators: { p_max_pu: { "ES1-solar": { "0": "0.5", "1": "0.6" } } },
	});
});

test("an edit copies only the changed series, and Undo snapshots share the rest", async () => {
	// Arrange
	await loadDraft("p", "n");
	const whole = new Float64Array(8760);
	writeSeriesDraft("p", "n", {
		baseVersion: "v-8",
		changes: {
			generators: {
				p_max_pu: { "ES1-solar": { "0": "0.5" }, "ES1-wind": { "0": "0.7" } },
			},
		},
		values: { generators: { p_max_pu: { "ES2-solar": whole } } },
	});
	const snapshot = readSeriesDraft("p", "n")?.draft;

	// Act
	writeSeriesDraft(
		"p",
		"n",
		withEdits(
			snapshot,
			{ version: "v-8", axis: axisFingerprint([]) },
			"generators",
			"p_max_pu",
			[{ component: "ES1-solar", index: 1, text: "0.6" }],
		),
	);

	// Assert
	const after = readSeriesDraft("p", "n")?.draft;
	expect(after?.changes.generators?.p_max_pu?.["ES1-wind"]).toBe(
		snapshot?.changes.generators?.p_max_pu?.["ES1-wind"],
	);
	expect(after?.values?.generators?.p_max_pu?.["ES2-solar"]).toBe(whole);
	expect(snapshot?.changes.generators?.p_max_pu?.["ES1-solar"]).toEqual({
		"0": "0.5",
	});
	expect(after?.changes.generators?.p_max_pu?.["ES1-solar"]).toEqual({
		"0": "0.5",
		"1": "0.6",
	});
});

test("a pair of old drafts on one base migrates into one record", async () => {
	// Arrange
	localStorage.setItem("composer.draft.p/n", JSON.stringify(edited));
	storeInIndexedDb("conductor", "series-drafts", "p/n", SOLAR_CELLS);

	// Act
	await loadDraft("p", "n");

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
	expect(readSeriesDraft("p", "n")?.draft).toEqual(SOLAR_CELLS);
	expect(storedInIndexedDb("conductor", "drafts", "p/n")).toEqual({
		baseVersion: "v-8",
		entries: edited.entries,
		series: SOLAR_CELLS.changes,
	});
	expect(localStorage.getItem("composer.draft.p/n")).toBeNull();
	expect(
		storedInIndexedDb("conductor", "series-drafts", "p/n"),
	).toBeUndefined();
});

test("a pair on different bases keeps the component draft and flags the series part stale", async () => {
	// Arrange
	localStorage.setItem("composer.draft.p/n", JSON.stringify(edited));
	storeInIndexedDb("conductor", "series-drafts", "p/n", {
		...SOLAR_CELLS,
		baseVersion: "v-7",
	});

	// Act
	await loadDraft("p", "n");

	// Assert
	expect(readDraft("p", "n")).toEqual(edited);
	expect(readSeriesDraft("p", "n")?.draft?.baseVersion).toBe("v-7");
	expect(storedInIndexedDb("conductor", "drafts", "p/n")).toMatchObject({
		baseVersion: "v-8",
		seriesBaseVersion: "v-7",
	});
});

test("a component edit leaves a series part on another base where it rests", async () => {
	// Arrange
	localStorage.setItem("composer.draft.p/n", JSON.stringify(edited));
	storeInIndexedDb("conductor", "series-drafts", "p/n", {
		...SOLAR_CELLS,
		baseVersion: "v-7",
	});
	await loadDraft("p", "n");

	// Act
	updateDraft("p", "n", "v-8", (draft) =>
		editField(draft, CCGT_KEY, "p_nom", 3500, CCGT),
	);

	// Assert
	expect(readSeriesDraft("p", "n")?.draft?.baseVersion).toBe("v-7");
	await draftsSettled();
	expect(storedInIndexedDb("conductor", "drafts", "p/n")).toMatchObject({
		baseVersion: "v-8",
		seriesBaseVersion: "v-7",
	});
});

test("a stored record that is not a draft reads as none", async () => {
	// Arrange
	storeInIndexedDb("conductor", "drafts", "p/n", {
		baseVersion: "v-1",
		entries: [{ op: "rename", type: "buses", name: "b" }],
		series: {},
	});
	storeInIndexedDb("conductor", "drafts", "p/m", { entries: 3 });

	// Act
	const drafts = [await loadDraft("p", "n"), await loadDraft("p", "m")];

	// Assert
	expect(drafts).toEqual([undefined, undefined]);
});

test("an emptied draft is removed from storage", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await waitFor(() =>
		expect(storedInIndexedDb("conductor", "drafts", "p/n")).toBeDefined(),
	);

	// Act
	writeDraft("p", "n", emptyDraft("v-8"));

	// Assert
	await waitFor(() =>
		expect(storedInIndexedDb("conductor", "drafts", "p/n")).toBeUndefined(),
	);
	expect(readDraft("p", "n")).toBeUndefined();
});

test("a write before the stored draft is read keeps what was stored", async () => {
	// Arrange
	storeInIndexedDb("conductor", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: [],
		series: SOLAR_CELLS.changes,
	});

	// Act
	updateDraft("p", "n", "v-8", () => edited);

	// Assert
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));
	expect(readSeriesDraft("p", "n")?.draft).toEqual(SOLAR_CELLS);
});

test("a write tells every subscriber", async () => {
	// Arrange
	await loadDraft("p", "n");
	const listener = vi.fn();
	const unsubscribe = subscribeDrafts(listener);

	// Act
	writeDraft("p", "n", edited);
	unsubscribe();
	writeDraft("p", "n", undefined);

	// Assert
	expect(listener).toHaveBeenCalledTimes(1);
});

test("a draft another tab writes reaches this one", async () => {
	// Arrange
	await loadDraft("p", "n");
	const listener = vi.fn();
	const unsubscribe = subscribeDrafts(listener);

	// Act
	storeInIndexedDb("conductor", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: edited.entries,
		series: {},
	});
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage("p/n");
	other.close();

	// Assert
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));
	expect(listener).toHaveBeenCalled();
	unsubscribe();
});

test("a write the browser refuses keeps the draft in the tab and warns once", async () => {
	// Arrange
	const warning = vi.spyOn(toast, "warning");
	await loadDraft("p", "n");
	refuseIndexedDbWrites();

	// Act
	writeDraft("p", "n", edited);
	writeSeriesDraft("p", "n", SOLAR_CELLS);

	// Assert
	await waitFor(() => expect(warning).toHaveBeenCalled());
	await new Promise((resolve) => setTimeout(resolve, 20));
	expect(warning).toHaveBeenCalledTimes(1);
	expect(warning).toHaveBeenCalledWith(
		"This browser would not store your draft.",
		expect.anything(),
	);
	expect(readDraft("p", "n")).toEqual(edited);
	expect(readSeriesDraft("p", "n")?.draft).toEqual(SOLAR_CELLS);
});

test.each([
	["discarded", () => writeDraftRecord("p", "n", undefined)],
	[
		"saved",
		() => {
			const saved = readDraftRecord("p", "n");
			if (saved !== undefined) {
				clearSaved("p", "n", saved);
			}
		},
	],
])(
	"a draft %s after its migration was refused does not come back on a reload",
	async (_, end) => {
		// Arrange
		localStorage.setItem("composer.draft.p/n", JSON.stringify(edited));
		storeInIndexedDb("conductor", "series-drafts", "p/n", SOLAR_CELLS);
		refuseIndexedDbWrites();
		await loadDraft("p", "n");
		clearIndexedDb();
		storeInIndexedDb("conductor", "series-drafts", "p/n", SOLAR_CELLS);

		// Act
		end();
		await reload();

		// Assert
		expect(readDraft("p", "n")).toBeUndefined();
		expect(readSeriesDraft("p", "n")?.draft).toBeUndefined();
	},
);

test("a draft over the cap of values warns once", async () => {
	// Arrange
	const warning = vi.spyOn(toast, "warning");
	await loadDraft("p", "n");
	const large = {
		baseVersion: "v-8",
		changes: {},
		values: {
			generators: {
				p_max_pu: { "ES1-solar": new Float64Array(DRAFT_VALUE_CAP) },
			},
		},
	};

	// Act
	writeSeriesDraft("p", "n", {
		...large,
		values: {
			generators: { p_max_pu: { "ES1-solar": new Float64Array(10) } },
		},
	});
	writeSeriesDraft("p", "n", large);
	writeSeriesDraft(
		"p",
		"n",
		withEdits(
			large,
			{ version: "v-8", axis: axisFingerprint([]) },
			"generators",
			"p_max_pu",
			[{ component: "ES1-solar", index: 0, text: "1" }],
		),
	);

	// Assert
	expect(warning).toHaveBeenCalledTimes(1);
	expect(warning).toHaveBeenCalledWith(
		"This draft holds over 2,000,000 values.",
		expect.anything(),
	);
});

const NEW_WIND = { type: "generators", name: "New wind" };
const windSeries = (name: string) => ({
	baseVersion: "v-8",
	changes: { generators: { p_max_pu: { [name]: { "0": "0.4" } } } },
});

test("a created component's series follow its rename and leave with its create", async () => {
	// Arrange
	await loadDraft("p", "n");
	const created = createComponent(emptyDraft("v-8"), "generators", {
		name: "New wind",
		bus: "ES1",
	});
	writeDraft("p", "n", created);
	writeSeriesDraft("p", "n", windSeries("New wind"));

	// Act
	updateDraft("p", "n", "v-8", (draft) =>
		renameComponent(draft, NEW_WIND, "Wind 2", undefined, []),
	);
	const renamed = readSeriesDraft("p", "n")?.draft;
	updateDraft("p", "n", "v-8", (draft) =>
		revertEntry(draft, { ...NEW_WIND, name: "Wind 2" }, []),
	);

	// Assert
	expect(renamed).toEqual(windSeries("Wind 2"));
	expect(readSeriesDraft("p", "n")?.draft).toBeUndefined();
});

test("a deleted component keeps its series out of the save, and Restore brings them back", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	writeSeriesDraft("p", "n", windSeries("ES1-ccgt"));
	const deletion = { cascade: false, referrers: [] };

	// Act
	updateDraft("p", "n", "v-8", (draft) =>
		deleteComponent(draft, CCGT_KEY, deletion, []),
	);
	const deleted = readDraft("p", "n");
	const savedWhileDeleted = seriesAfterBatch(windSeries("ES1-ccgt"), deleted);
	updateDraft("p", "n", "v-8", (draft) => restoreComponent(draft, CCGT_KEY));

	// Assert
	expect(savedWhileDeleted.changes).toEqual({});
	expect(readSeriesDraft("p", "n")?.draft).toEqual(windSeries("ES1-ccgt"));
});

test("the save keys a renamed component's series by its name after the batch", () => {
	// Arrange
	const renamed = renameComponent(edited, CCGT_KEY, "ES1-gas", CCGT, []);

	// Act
	const saved = seriesAfterBatch(windSeries("ES1-ccgt"), renamed);

	// Assert
	expect(saved).toEqual(windSeries("ES1-gas"));
});

test("a write made before the stored draft is read is stored once the drafts settle", async () => {
	// Arrange
	writeDraft("p", "n", edited);

	// Act
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", "drafts", "p/n")).toMatchObject({
		entries: edited.entries,
	});
});

test("a series edit made before another tab's component write is read keeps both", async () => {
	// Arrange
	await loadDraft("p", "n");
	const unsubscribe = subscribeDrafts(() => {});
	storeInIndexedDb("conductor", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: edited.entries,
		series: {},
		stamp: "another tab",
	});
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage("p/n");
	other.close();

	// Act
	writeSeriesDraft("p", "n", SOLAR_CELLS);
	await draftsSettled();

	// Assert
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));
	expect(readSeriesDraft("p", "n")?.draft).toEqual(SOLAR_CELLS);
	expect(storedInIndexedDb("conductor", "drafts", "p/n")).toMatchObject({
		entries: edited.entries,
		series: SOLAR_CELLS.changes,
	});
	unsubscribe();
});

test("a write after this tab's own reads no stored record", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeDraft("p", "n", edited);
	await draftsSettled();
	const before = indexedDbReads();

	// Act
	writeSeriesDraft("p", "n", SOLAR_CELLS);
	await draftsSettled();

	// Assert
	expect(indexedDbReads()).toBe(before);
	expect(storedInIndexedDb("conductor", "drafts", "p/n")).toMatchObject({
		entries: edited.entries,
		series: SOLAR_CELLS.changes,
	});
});

test("a write after another tab's unannounced write keeps both", async () => {
	// Arrange
	await loadDraft("p", "n");
	writeSeriesDraft("p", "n", SOLAR_CELLS);
	await draftsSettled();
	storeInIndexedDb("conductor", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: edited.entries,
		series: {},
		stamp: "another tab",
	});

	// Act
	writeSeriesDraft("p", "n", SOLAR_CELLS);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", "drafts", "p/n")).toMatchObject({
		entries: edited.entries,
		series: SOLAR_CELLS.changes,
	});
	expect(readDraft("p", "n")).toEqual(edited);
});

test("a write is announced to other tabs while nothing here subscribes", async () => {
	// Arrange
	await loadDraft("p", "n");
	const heard: unknown[] = [];
	const other = new BroadcastChannel("conductor.drafts");
	onTestFinished(() => other.close());
	other.onmessage = (event) => heard.push(event.data);

	// Act
	writeDraft("p", "n", edited);
	await draftsSettled();

	// Assert
	await waitFor(() => expect(heard).toContain("p/n"));
});

test("a draft another tab writes while nothing here subscribes is shown once a page subscribes again", async () => {
	// Arrange
	await loadDraft("p", "n");
	subscribeDrafts(() => {})();
	storeInIndexedDb("conductor", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: edited.entries,
		series: {},
		stamp: "another tab",
	});
	const other = new BroadcastChannel("conductor.drafts");
	other.postMessage("p/n");
	other.close();

	// Act
	const unsubscribe = subscribeDrafts(() => {});
	onTestFinished(unsubscribe);

	// Assert
	await waitFor(() => expect(readDraft("p", "n")).toEqual(edited));
});
