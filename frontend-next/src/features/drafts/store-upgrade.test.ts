import { waitFor } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { DRAFT_STORE, loadDraft, readDraft } from "@/features/drafts/store";
import "@/i18n";
import { openInAnotherTab, storeInIndexedDb } from "@/test/indexed-db";
import { toast } from "@/ui/toast";

test("a tab from an earlier build that holds the drafts open is named, and the drafts load once it closes", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	const close = vi.spyOn(toast, "close");
	const entries = [
		{ op: "create", type: "buses", name: "b9", body: { v_nom: 1 } },
	];
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries,
		series: {},
	});
	const closeOther = openInAnotherTab("conductor", 3);

	// Act
	const loading = loadDraft("p", "n");
	try {
		await waitFor(() =>
			expect(add).toHaveBeenCalledWith(
				expect.objectContaining({
					title: "Close Conductor's other tabs to load your drafts.",
				}),
			),
		);
	} finally {
		closeOther();
	}
	await loading;

	// Assert
	expect(readDraft("p", "n")).toEqual({ baseVersion: "v7", entries });
	expect(close).toHaveBeenCalled();
});

test("the drafts load when the earlier build's tab closes just as this one opens", async () => {
	// Arrange
	const entries = [
		{ op: "create", type: "buses", name: "b9", body: { v_nom: 1 } },
	];
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries,
		series: {},
	});
	const closeOther = openInAnotherTab("conductor", 3);
	const open = indexedDB.open.bind(indexedDB);
	const spy = vi.spyOn(indexedDB, "open").mockImplementation((...args) => {
		const request = open(...args);
		closeOther();
		return request;
	});
	onTestFinished(() => spy.mockRestore());

	// Act
	await loadDraft("p", "n");

	// Assert
	expect(readDraft("p", "n")).toEqual({ baseVersion: "v7", entries });
});

test("a later build's upgrade is not held up by this tab", async () => {
	// Arrange
	await loadDraft("p", "m");

	// Act
	const upgraded = await new Promise((resolve) => {
		const request = indexedDB.open("conductor", 99);
		request.onblocked = () => resolve("blocked");
		request.onsuccess = () => resolve("upgraded");
	});

	// Assert
	expect(upgraded).toBe("upgraded");
});
