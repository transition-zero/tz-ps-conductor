import { getGetImportResponseMock } from "@tz-ps-conductor/sdk/generated/imports/imports.msw";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { afterEach, expect, test, vi } from "vitest";
import {
	readStoredImports,
	rememberUpload,
	uploadOf,
	useImportTray,
} from "@/features/networks/use-import-tray";
import {
	MISALIGNED_SERIES,
	REFUSED_LINK_BUS,
	UNSHOWN_ERROR,
} from "@/test/import-messages";

const anImport = (overrides: Partial<NetworkImport> = {}) =>
	getGetImportResponseMock({
		id: "imp-1",
		name: "scigrid-de",
		status: "running",
		phase: "reading",
		network: null,
		problems: [],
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

test("a finished import older than a day is dropped on load, and a running one or one inside the day is kept", () => {
	// Arrange
	const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
	const recent = new Date(Date.now() - 23 * 60 * 60 * 1000).toISOString();
	localStorage.setItem(
		"conductor.imports",
		JSON.stringify([
			{
				id: "old",
				status: "succeeded",
				submitted_at: old,
				finished_at: old,
				counts: null,
			},
			{
				id: "recent",
				status: "succeeded",
				submitted_at: recent,
				finished_at: recent,
				counts: null,
			},
			{
				id: "slow",
				status: "running",
				submitted_at: old,
				finished_at: null,
				counts: null,
			},
		]),
	);

	// Act
	const entries = readStoredImports();

	// Assert
	expect(entries.map((entry) => entry.id)).toEqual(["recent", "slow"]);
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
				counts: null,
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

test("a change starts from the list another tab stored, not this tab's copy", () => {
	// Arrange
	useImportTray.getState().track(anImport({ id: "mine" }));
	const theirs = JSON.parse(localStorage.getItem("conductor.imports") ?? "[]");
	localStorage.setItem(
		"conductor.imports",
		JSON.stringify([{ ...theirs[0], id: "theirs" }, ...theirs]),
	);

	// Act
	useImportTray.getState().update(anImport({ id: "mine", phase: "saving" }));

	// Assert
	expect(stored().map((entry: { id: string }) => entry.id)).toEqual([
		"theirs",
		"mine",
	]);
});

test("storage that cannot be read keeps the list in memory through later changes", () => {
	// Arrange
	vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
		throw new DOMException("blocked", "SecurityError");
	});
	const tray = useImportTray.getState();

	// Act
	tray.track(anImport());
	tray.update(anImport({ phase: "saving" }));
	tray.track(anImport({ id: "imp-2" }));

	// Assert
	expect(useImportTray.getState().entries.map((entry) => entry.id)).toEqual([
		"imp-2",
		"imp-1",
	]);
});

test("storage that refuses a write keeps later changes in memory, not the stored list", () => {
	// Arrange
	useImportTray.getState().track(anImport({ id: "stored" }));
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new DOMException("full", "QuotaExceededError");
	});

	// Act
	useImportTray.getState().track(anImport({ id: "new" }));
	useImportTray.getState().update(anImport({ id: "stored", phase: "saving" }));

	// Assert
	expect(useImportTray.getState().entries.map((entry) => entry.id)).toEqual([
		"new",
		"stored",
	]);
});

test("a late running answer does not take back an end another tab stored", () => {
	// Arrange
	const tray = useImportTray.getState();
	tray.track(anImport({ status: "succeeded" }));

	// Act
	tray.update(anImport({ status: "running" }));

	// Assert
	expect(useImportTray.getState().entries[0]?.status).toBe("succeeded");
});

test("another tab's list does not replace this tab's while this tab could not store", () => {
	// Arrange
	useImportTray.getState().track(anImport({ id: "stored" }));
	const write = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(() => {
			throw new DOMException("full", "QuotaExceededError");
		});
	useImportTray.getState().track(anImport({ id: "unstored" }));
	write.mockRestore();

	// Act
	window.dispatchEvent(
		new StorageEvent("storage", { key: "conductor.imports" }),
	);

	// Assert
	expect(useImportTray.getState().entries.map((entry) => entry.id)).toEqual([
		"unstored",
		"stored",
	]);
});

test("Clear finished releases the files of the imports it removes", () => {
	// Arrange
	const tray = useImportTray.getState();
	rememberUpload("done", {
		file: new File(["x"], "a.nc"),
		format: "f",
		framework: "pypsa",
	});
	tray.track(anImport({ id: "done", status: "succeeded" }));
	rememberUpload("failed", {
		file: new File(["x"], "b.nc"),
		format: "f",
		framework: "pypsa",
	});
	tray.track(anImport({ id: "failed", status: "failed" }));

	// Act
	tray.clearFinished();

	// Assert
	expect(uploadOf("done")).toBeUndefined();
	expect(uploadOf("failed")).toBeDefined();
});

test("another tab clearing storage empties the tray", () => {
	// Arrange
	useImportTray.getState().track(anImport());
	localStorage.clear();

	// Act
	window.dispatchEvent(new StorageEvent("storage", { key: null }));

	// Assert
	expect(useImportTray.getState().entries).toEqual([]);
});

test("a stored entry without counts is dropped", () => {
	// Arrange
	localStorage.setItem(
		"conductor.imports",
		JSON.stringify([
			{
				id: "edited",
				status: "succeeded",
				submitted_at: new Date().toISOString(),
				finished_at: new Date().toISOString(),
			},
		]),
	);

	// Act
	const entries = readStoredImports();

	// Assert
	expect(entries).toEqual([]);
});

test("a failed import stores its first problem only, whatever the rest of the list holds", () => {
	// Arrange
	const tray = useImportTray.getState();

	// Act
	tray.track(
		anImport({
			status: "failed",
			finished_at: new Date().toISOString(),
			error: UNSHOWN_ERROR,
			problems: [REFUSED_LINK_BUS, MISALIGNED_SERIES],
		}),
	);

	// Assert
	expect(stored()).toEqual([
		expect.objectContaining({ problem: REFUSED_LINK_BUS }),
	]);
	expect(JSON.stringify(stored())).not.toContain(MISALIGNED_SERIES.message);
	expect(JSON.stringify(stored())).not.toContain(UNSHOWN_ERROR);
});

test("a stored entry from a session before the problem reads back with none", () => {
	// Arrange
	localStorage.setItem(
		"conductor.imports",
		JSON.stringify([
			{
				id: "earlier",
				status: "failed",
				submitted_at: new Date().toISOString(),
				finished_at: new Date().toISOString(),
				counts: null,
			},
		]),
	);

	// Act
	const entries = readStoredImports();

	// Assert
	expect(entries).toEqual([
		expect.objectContaining({ id: "earlier", problem: null }),
	]);
});

test("an import's end is claimed once, and not at all for an entry the tray does not hold", () => {
	// Arrange
	const tray = useImportTray.getState();
	tray.track(anImport());

	// Act
	const first = tray.markReported("imp-1");
	const second = tray.markReported("imp-1");
	const missing = tray.markReported("gone");

	// Assert
	expect([first, second, missing]).toEqual([true, false, false]);
});

test("an end another tab already claimed is not claimed again", () => {
	// Arrange
	const tray = useImportTray.getState();
	tray.track(anImport());
	localStorage.setItem(
		"conductor.imports",
		JSON.stringify(
			stored().map((entry: object) => ({ ...entry, reported: true })),
		),
	);

	// Act
	const claimed = tray.markReported("imp-1");

	// Assert
	expect(claimed).toBe(false);
});
