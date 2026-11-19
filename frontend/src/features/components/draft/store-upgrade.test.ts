import { waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { expect, test, vi } from "vitest";
import { openInAnotherTab, storeInIndexedDb } from "#/test/indexed-db";
import { loadDraft } from "./store";

// Its own file, since the store opens the database once per module.
test("a tab from an earlier build that holds the drafts open is named, and the drafts load once it closes", async () => {
	// Arrange
	const warning = vi.spyOn(toast, "warning");
	const dismiss = vi.spyOn(toast, "dismiss");
	const entries = [
		{ op: "create", type: "buses", name: "ES9", body: { v_nom: 1 } },
	];
	storeInIndexedDb("composer", "drafts", "p/n", {
		baseVersion: "v-8",
		entries,
		series: {},
	});
	const close = openInAnotherTab("composer", 1);

	// Act
	const loading = loadDraft("p", "n");
	await waitFor(() =>
		expect(warning).toHaveBeenCalledWith(
			"Close Conductor's other tabs to load your drafts.",
			expect.anything(),
		),
	);
	close();

	// Assert
	expect(await loading).toEqual({ baseVersion: "v-8", entries });
	expect(dismiss).toHaveBeenCalled();
});

test("a later build's upgrade is not held up by this tab", async () => {
	// Arrange
	await loadDraft("p", "m");

	// Act
	const upgraded = await new Promise((resolve) => {
		const request = indexedDB.open("composer", 99);
		request.onblocked = () => resolve("blocked");
		request.onsuccess = () => resolve("upgraded");
	});

	// Assert
	expect(upgraded).toBe("upgraded");
});
