import { waitFor } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { DRAFT_STORE, loadDraft, readDraft } from "@/features/drafts/store";
import "@/i18n";
import { openInAnotherTab, storeInIndexedDb } from "@/test/indexed-db";
import { toast } from "@/ui/toast";

test("a tab from an earlier build that holds the drafts open is named until it closes, and the drafts then load", async () => {
	// Arrange
	const add = vi.spyOn(toast, "add");
	const close = vi.spyOn(toast, "close");
	const entries = [
		{
			op: "create",
			type: "buses",
			name: "b9",
			id: "id-b9",
			body: { v_nom: 1 },
		},
	];
	storeInIndexedDb("conductor", DRAFT_STORE, "p/n", {
		baseVersion: "v7",
		entries,
		series: {},
	});
	const closeOther = openInAnotherTab("conductor", 3);
	const loading = loadDraft("p", "n");
	let warning: string | undefined;
	try {
		await waitFor(() => {
			warning = add.mock.calls.find(
				([options]) =>
					options.title === "Close Conductor's other tabs to load your drafts.",
			)?.[0].id;
			expect(warning).toBeDefined();
		});
		expect(close).not.toHaveBeenCalledWith(warning);
	} finally {
		// Act
		closeOther();
	}
	await loading;

	// Assert
	expect(close).toHaveBeenCalledWith(warning);
	expect(readDraft("p", "n")).toEqual({ baseVersion: "v7", entries });
});

test("the drafts load when the earlier build's tab closes just as this one opens", async () => {
	// Arrange
	const entries = [
		{
			op: "create",
			type: "buses",
			name: "b9",
			id: "id-b9",
			body: { v_nom: 1 },
		},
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
	const entries = [
		{
			op: "create",
			type: "buses",
			name: "b9",
			id: "id-b9",
			body: { v_nom: 1 },
		},
	];
	storeInIndexedDb("conductor", DRAFT_STORE, "p/m", {
		baseVersion: "v7",
		entries,
		series: {},
	});
	await loadDraft("p", "m");
	expect(readDraft("p", "m")).toEqual({ baseVersion: "v7", entries });

	// Act
	const upgraded = await new Promise((resolve) => {
		const request = indexedDB.open("conductor", 99);
		request.onblocked = () => resolve("blocked");
		request.onsuccess = () => {
			request.result.close();
			resolve("upgraded");
		};
	});

	// Assert
	expect(upgraded).toBe("upgraded");
});
