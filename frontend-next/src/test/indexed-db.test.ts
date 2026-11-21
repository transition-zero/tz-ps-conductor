import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { openInAnotherTab } from "@/test/indexed-db";

const tick = () => new Promise((resolve) => setTimeout(resolve));

function opened(request: IDBOpenDBRequest): Promise<IDBDatabase> {
	return new Promise((resolve) => {
		request.onsuccess = () => resolve(request.result);
	});
}

test("an upgrade waits for an open connection as well as another tab to close", async () => {
	// Arrange
	const older = await opened(indexedDB.open("fake", 1));
	const closeOther = openInAnotherTab("fake", 1);
	const upgraded: IDBDatabase[] = [];
	const request = indexedDB.open("fake", 2);
	request.onsuccess = () => upgraded.push(request.result);
	await tick();

	// Act
	closeOther();
	await tick();
	await tick();
	const whileOlderOpen = upgraded.length;
	older.close();

	// Assert
	expect(whileOlderOpen).toBe(0);
	await waitFor(() => expect(upgraded).toHaveLength(1));
	upgraded[0]?.close();
});
