import { expect, test } from "vitest";
import { editField, emptyDraft } from "@/features/drafts/draft";
import {
	forgetNetworkOnDelete,
	forgetProjectOnDelete,
} from "@/features/drafts/forget-on-delete";
import {
	DRAFT_STORE,
	draftsSettled,
	loadDraft,
	readDraftRecord,
} from "@/features/drafts/store";
import "@/i18n";
import {
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";

const { entries } = editField(
	emptyDraft("v7"),
	{ type: "generators", name: "g1" },
	"p_nom",
	20,
	undefined,
);
const draft = { baseVersion: "v7", entries, series: {} };

test("a deleted network's draft goes, and its neighbours' stay", async () => {
	// Arrange
	for (const key of ["gb/zonal", "gb/nodal"])
		storeInIndexedDb("conductor", DRAFT_STORE, key, draft);
	await loadDraft("gb", "zonal");
	expect(readDraftRecord("gb", "zonal")).toBeDefined();

	// Act
	await forgetNetworkOnDelete("gb", "zonal", Date.now());
	await draftsSettled();

	// Assert
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, "gb/zonal"),
	).toBeUndefined();
	expect(readDraftRecord("gb", "zonal")).toBeUndefined();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "gb/nodal")).toBeDefined();
});

test("a delete answered after another tab was granted the network's lock leaves the draft", async () => {
	// Arrange
	const sentAt = Date.now() - 60_000;
	storeInIndexedDb("conductor", DRAFT_STORE, "gb/zonal", draft);
	storeInIndexedDb(
		"conductor",
		"meta",
		`writer/gb/zonal/${sentAt + 30_000}:another tab`,
		true,
	);

	// Act
	await forgetNetworkOnDelete("gb", "zonal", sentAt);

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "gb/zonal")).toBeDefined();
});

test("a deleted project's drafts go, and a project whose name starts the same keeps its own", async () => {
	// Arrange
	for (const key of ["gb/zonal", "gb/nodal", "gb2/zonal"])
		storeInIndexedDb("conductor", DRAFT_STORE, key, draft);

	// Act
	await forgetProjectOnDelete("gb");
	await draftsSettled();

	// Assert
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, "gb/zonal"),
	).toBeUndefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, "gb/nodal"),
	).toBeUndefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, "gb2/zonal"),
	).toBeDefined();
});

test("a deleted network's draft leaves the tab even when the browser refuses the delete", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "gb/zonal", draft);
	await loadDraft("gb", "zonal");
	const allow = refuseIndexedDbWrites();

	// Act
	await forgetNetworkOnDelete("gb", "zonal", Date.now());
	await draftsSettled();
	allow();

	// Assert
	expect(readDraftRecord("gb", "zonal")).toBeUndefined();
});
