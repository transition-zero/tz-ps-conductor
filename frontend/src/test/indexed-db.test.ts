import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import {
	holdIndexedDbWrites,
	openInAnotherTab,
	storedInIndexedDb,
} from "@/test/indexed-db";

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

test("an upgrade holds back a later open of the same version until it has run", async () => {
	// Arrange
	const older = await opened(indexedDB.open("fake-queue", 1));
	const events: string[] = [];
	const first = indexedDB.open("fake-queue", 2);
	first.onupgradeneeded = () => events.push("upgrade");
	first.onsuccess = () => events.push("first");
	const second = indexedDB.open("fake-queue", 2);
	second.onsuccess = () => events.push("second");
	await tick();
	await tick();

	// Act
	const before = [...events];
	older.close();

	// Assert
	expect(before).toEqual([]);
	await waitFor(() => expect(events).toEqual(["upgrade", "first", "second"]));
	first.result.close();
	second.result.close();
});

test("an upgrade goes ahead when its blocked handler closes the last open connection", async () => {
	// Arrange
	const older = await opened(indexedDB.open("fake-blocked", 1));
	const request = indexedDB.open("fake-blocked", 2);
	request.onblocked = () => older.close();

	// Act
	const upgraded = await opened(request);

	// Assert
	expect(upgraded).toBeDefined();
	upgraded.close();
});

test("a put stores the value as it was when the put was made", async () => {
	// Arrange
	const database = await new Promise<IDBDatabase>((resolve) => {
		const request = indexedDB.open("fake-clone", 1);
		request.onupgradeneeded = () => request.result.createObjectStore("s");
		request.onsuccess = () => resolve(request.result);
	});
	const value = { p_nom: 20 };
	const release = holdIndexedDbWrites();
	const store = database.transaction("s", "readwrite").objectStore("s");

	// Act
	store.put(value, "k");
	value.p_nom = 30;
	release();
	await tick();
	await tick();

	// Assert
	expect(storedInIndexedDb("fake-clone", "s", "k")).toEqual({ p_nom: 20 });
	database.close();
});

test("a put of a value that cannot be cloned throws to its caller", async () => {
	// Arrange
	const database = await new Promise<IDBDatabase>((resolve) => {
		const request = indexedDB.open("fake-cloneerror", 1);
		request.onupgradeneeded = () => request.result.createObjectStore("s");
		request.onsuccess = () => resolve(request.result);
	});
	const store = database.transaction("s", "readwrite").objectStore("s");

	// Act
	const put = () => store.put(() => {}, "k");

	// Assert
	expect(put).toThrow();
	database.close();
});
