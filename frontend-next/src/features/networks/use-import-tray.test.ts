import { getGetImportResponseMock } from "@tz-ps-conductor/sdk/generated/imports/imports.msw";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { afterEach, expect, test, vi } from "vitest";
import {
	readStoredImports,
	useImportTray,
} from "@/features/networks/use-import-tray";

const anImport = (overrides: Partial<NetworkImport> = {}) =>
	getGetImportResponseMock({
		id: "imp-1",
		name: "scigrid-de",
		status: "running",
		phase: "reading",
		network: null,
		submitted_at: new Date().toISOString(),
		finished_at: null,
		...overrides,
	});

const stored = () =>
	JSON.parse(localStorage.getItem("conductor.imports") ?? "[]");

afterEach(() => {
	vi.restoreAllMocks();
});

test("an import is tracked, updated and forgotten, and each change is stored", () => {
	// Arrange
	const tray = useImportTray.getState();

	// Act
	tray.track(anImport());
	tray.update(anImport({ phase: "saving" }));

	// Assert
	expect(stored()).toMatchObject([{ id: "imp-1", phase: "saving" }]);
	tray.forget("imp-1");
	expect(stored()).toEqual([]);
});

test("Clear finished keeps what is running and what failed", () => {
	// Arrange
	const tray = useImportTray.getState();
	tray.track(anImport({ id: "running" }));
	tray.track(anImport({ id: "failed", status: "failed" }));
	tray.track(anImport({ id: "done", status: "succeeded" }));
	tray.track(anImport({ id: "cancelled", status: "cancelled" }));

	// Act
	tray.clearFinished();

	// Assert
	expect(useImportTray.getState().entries.map((entry) => entry.id)).toEqual([
		"failed",
		"running",
	]);
});

test("a finished import older than a week is dropped on load, and a running one is kept", () => {
	// Arrange
	const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
	localStorage.setItem(
		"conductor.imports",
		JSON.stringify([
			{ id: "old", status: "succeeded", submitted_at: old, finished_at: old },
			{ id: "slow", status: "running", submitted_at: old, finished_at: null },
		]),
	);

	// Act
	const entries = readStoredImports();

	// Assert
	expect(entries.map((entry) => entry.id)).toEqual(["slow"]);
});

test("an unreadable stored list reads as empty", () => {
	// Arrange
	localStorage.setItem("conductor.imports", "{not json");

	// Act & Assert
	expect(readStoredImports()).toEqual([]);
});

test("a change another tab stores reaches this tab", () => {
	// Arrange
	localStorage.setItem(
		"conductor.imports",
		JSON.stringify([
			{
				id: "elsewhere",
				status: "queued",
				submitted_at: new Date().toISOString(),
			},
		]),
	);

	// Act
	window.dispatchEvent(
		new StorageEvent("storage", { key: "conductor.imports" }),
	);

	// Assert
	expect(useImportTray.getState().entries.map((entry) => entry.id)).toEqual([
		"elsewhere",
	]);
});

test("storage that refuses writes keeps the list in memory", () => {
	// Arrange
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new DOMException("blocked", "SecurityError");
	});

	// Act
	useImportTray.getState().track(anImport());

	// Assert
	expect(useImportTray.getState().entries.map((entry) => entry.id)).toEqual([
		"imp-1",
	]);
});
