import { expect, test } from "vitest";
import {
	abortIndexedDbCommits,
	storedInIndexedDb,
	storeInIndexedDb,
} from "#/test/indexed-db";
import {
	discardDraft,
	draftsSettled,
	forgetLoadedDrafts,
	loadDraft,
	loadSeriesDraft,
	writeDraft,
} from "./store";

const ENTRIES = [
	{ op: "create", type: "buses", name: "ES9", body: { v_nom: 1 } },
];
const SOLAR_CELLS = {
	baseVersion: "v-8",
	changes: { generators: { p_max_pu: { "ES1-solar": { "0": "0.5" } } } },
};

test("a draft saved before the rename is offered after it, from both stores", async () => {
	// Arrange
	storeInIndexedDb("composer", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: ENTRIES,
		series: {},
	});
	storeInIndexedDb("composer", "series-drafts", "p/m", SOLAR_CELLS);

	// Act
	forgetLoadedDrafts();
	const draft = await loadDraft("p", "n");
	const series = await loadSeriesDraft("p", "m");

	// Assert
	expect(draft).toEqual({ baseVersion: "v-8", entries: ENTRIES });
	expect(series).toEqual(SOLAR_CELLS);
	expect(storedInIndexedDb("composer", "drafts", "p/n")).toBeUndefined();
	expect(storedInIndexedDb("composer", "series-drafts", "p/m")).toBeUndefined();
});

test("a draft already in conductor is kept over the one saved before the rename", async () => {
	// Arrange
	storeInIndexedDb("composer", "drafts", "p/n", {
		baseVersion: "v-7",
		entries: [],
		series: {},
	});
	storeInIndexedDb("conductor", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: ENTRIES,
		series: {},
	});

	// Act
	forgetLoadedDrafts();
	const draft = await loadDraft("p", "n");

	// Assert
	expect(draft).toEqual({ baseVersion: "v-8", entries: ENTRIES });
});

test("an aborted copy leaves the drafts saved before the rename as they were", async () => {
	// Arrange
	const record = { baseVersion: "v-8", entries: ENTRIES, series: {} };
	storeInIndexedDb("composer", "drafts", "p/n", record);
	abortIndexedDbCommits();

	// Act
	forgetLoadedDrafts();
	await loadDraft("p", "n");

	// Assert
	expect(storedInIndexedDb("composer", "drafts", "p/n")).toEqual(record);
	expect(storedInIndexedDb("conductor", "drafts", "p/n")).toBeUndefined();
});

test("a build from before the rename can no longer open its drafts", async () => {
	// Arrange
	forgetLoadedDrafts();
	await loadDraft("p", "n");

	// Act
	const error = await new Promise<DOMException | null>((resolve) => {
		const request = indexedDB.open("composer", 3);
		request.onsuccess = () => resolve(null);
		request.onerror = () => resolve(request.error);
	});

	// Assert
	expect(error?.name).toBe("VersionError");
});

test("a discarded draft stays discarded when the old database still holds it", async () => {
	// Arrange
	const record = { baseVersion: "v-8", entries: ENTRIES, series: {} };
	storeInIndexedDb("composer", "drafts", "p/n", record);
	forgetLoadedDrafts();
	await loadDraft("p", "n");
	await discardDraft("p", "n");
	storeInIndexedDb("composer", "drafts", "p/n", record);

	// Act
	await draftsSettled();
	forgetLoadedDrafts();
	const draft = await loadDraft("p", "n");

	// Assert
	expect(draft).toBeUndefined();
	expect(storedInIndexedDb("composer", "drafts", "p/n")).toBeUndefined();
});

test("a failed copy does not lose the draft saved before the rename", async () => {
	// Arrange
	storeInIndexedDb("composer", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: ENTRIES,
		series: {},
	});
	const stopAborting = abortIndexedDbCommits();
	forgetLoadedDrafts();
	await loadDraft("p", "n");
	stopAborting();
	writeDraft("p", "n", {
		baseVersion: "v-9",
		entries: [{ op: "create", type: "buses", name: "ES10", body: {} }],
	});

	// Act
	await draftsSettled();
	forgetLoadedDrafts();
	const draft = await loadDraft("p", "n");

	// Assert
	expect(draft).toEqual({ baseVersion: "v-8", entries: ENTRIES });
});

test("a failed clear after the copy still opens the drafts, and the next load clears the old database", async () => {
	// Arrange
	storeInIndexedDb("composer", "drafts", "p/n", {
		baseVersion: "v-8",
		entries: ENTRIES,
		series: {},
	});
	const stopAborting = abortIndexedDbCommits("composer");
	forgetLoadedDrafts();

	// Act
	const draft = await loadDraft("p", "n");
	stopAborting();
	const left = storedInIndexedDb("composer", "drafts", "p/n");
	forgetLoadedDrafts();
	await loadDraft("p", "n");

	// Assert
	expect(draft).toEqual({ baseVersion: "v-8", entries: ENTRIES });
	expect(left).toBeDefined();
	expect(storedInIndexedDb("composer", "drafts", "p/n")).toBeUndefined();
});
