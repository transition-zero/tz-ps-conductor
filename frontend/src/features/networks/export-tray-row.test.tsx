import {
	getCancelExportMockHandler,
	getExportNetworkMockHandler,
	getGetExportMockHandler,
} from "@tz-ps-conductor/sdk/generated/exports/exports.msw";
import type {
	ExportFailureReason,
	NetworkExport,
} from "@tz-ps-conductor/sdk/generated/model";
import { delay, HttpResponse, http } from "msw";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	rememberStarted,
	startedHere,
	takeStarted,
	useExportTray,
} from "@/features/networks/use-export-tray";
import { captureDownloads } from "@/test/download";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const downloads = captureDownloads();

function anExport(overrides: Partial<NetworkExport> = {}): NetworkExport {
	return {
		id: "exp-1",
		status: "running",
		project: "gb",
		name: "zonal",
		version_id: "v2",
		framework: "PyPSA",
		format: "pypsa-netcdf",
		file_name: "zonal.nc",
		has_file: false,
		submitted_at: new Date().toISOString(),
		started_at: new Date().toISOString(),
		finished_at: null,
		error: null,
		failure_reason: null,
		problems: [],
		...overrides,
	};
}

const finished = (overrides: Partial<NetworkExport>) =>
	anExport({ finished_at: new Date().toISOString(), ...overrides });

function problem(status: number, slug: string, detail: string) {
	return HttpResponse.json(
		{ type: `/problems/${slug}`, status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

let current: NetworkExport;
let reads: number;

beforeEach(() => {
	current = anExport();
	reads = 0;
	server.use(
		getGetExportMockHandler(() => {
			reads += 1;
			return current;
		}),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	// The set of exports this tab started lives in the module, past the store's reset.
	for (const id of ["exp-1", "exp-2"]) takeStarted(id);
});

async function showTray(
	exported: NetworkExport,
	{
		startedHere = false,
		versionNumber = 2 as number | null,
	}: { startedHere?: boolean; versionNumber?: number | null } = {},
) {
	if (startedHere) rememberStarted(exported.id);
	useExportTray
		.getState()
		.track(exported, { title: "PyPSA NetCDF", version_number: versionNumber });
	await renderWithRouter({ initialLocation: "/" });
}

async function openTray(name: RegExp | string) {
	await userEvent.click(await screen.findByRole("button", { name }));
	return within(await screen.findByRole("dialog", { name: "Activity" }));
}

test("a running export shows in the tray with the format it writes, and Cancel", async () => {
	// Arrange
	await showTray(anExport());

	// Act
	const tray = await openTray("Activity: 1 running");

	// Assert
	expect(tray.getByText("zonal")).toBeVisible();
	expect(tray.getByText("Exporting PyPSA NetCDF")).toBeVisible();
	expect(tray.getByText(/^Exporting ·/)).toBeVisible();
	expect(tray.getByRole("button", { name: "Cancel" })).toBeVisible();
});

test("a queued export shows as waiting", async () => {
	// Arrange
	current = anExport({ status: "queued", started_at: null });
	await showTray(current);

	// Act
	const tray = await openTray("Activity: 1 running");

	// Assert
	expect(tray.getByText(/^Waiting ·/)).toBeVisible();
});

test("Cancel ends the export as Cancelled", async () => {
	// Arrange
	const cancelled: string[] = [];
	server.use(
		getCancelExportMockHandler(({ params }) => {
			cancelled.push(String(params.id));
			return finished({ status: "cancelled" });
		}),
	);
	await showTray(anExport());
	const tray = await openTray("Activity: 1 running");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(await tray.findByText("Cancelled")).toBeVisible();
	expect(tray.queryByRole("button", { name: "Cancel" })).toBeNull();
	expect(cancelled).toEqual(["exp-1"]);
});

test("a poll that answers late, still running, does not take back a cancel", async () => {
	// Arrange
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	server.use(getCancelExportMockHandler(finished({ status: "cancelled" })));
	await showTray(anExport(), { startedHere: true });
	const tray = await openTray("Activity: 1 running");
	await waitFor(() => expect(reads).toBe(1));
	await userEvent.click(tray.getByRole("button", { name: "Cancel" }));
	await tray.findByText("Cancelled");
	current = anExport({ started_at: new Date(0).toISOString() });

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(1_000));

	// Assert
	expect(reads).toBe(2);
	expect(tray.getByText("Cancelled")).toBeVisible();
	expect(tray.queryByRole("button", { name: "Cancel" })).toBeNull();
});

test("a cancel refused as export-finished reads the export again and shows how it ended", async () => {
	// Arrange
	// Holds the poll, so only the cancel's own read can show the end.
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	server.use(
		http.post("*/exports/:id\\:cancel", () =>
			problem(409, "export-finished", "The export has finished."),
		),
	);
	await showTray(anExport());
	const tray = await openTray("Activity: 1 running");
	await waitFor(() => expect(reads).toBeGreaterThan(0));
	const readsBefore = reads;
	current = finished({ status: "failed", failure_reason: "out-of-memory" });

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(await tray.findByText("The export ran out of memory.")).toBeVisible();
	expect(reads).toBeGreaterThan(readsBefore);
	expect(
		screen.queryByText("Could not cancel the export. Try again."),
	).toBeNull();
});

test("a cancel that fails for another reason says so and keeps the row running", async () => {
	// Arrange
	server.use(
		http.post("*/exports/:id\\:cancel", () =>
			problem(503, "storage-unavailable", "Storage is down."),
		),
	);
	await showTray(anExport());
	const tray = await openTray("Activity: 1 running");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(
		await screen.findByText("Could not cancel the export. Try again."),
	).toBeVisible();
	expect(tray.getByText("Exporting PyPSA NetCDF")).toBeVisible();
});

test("an export that succeeds in the tab that started it saves the file and toasts", async () => {
	// Arrange
	current = finished({ status: "succeeded", has_file: true });

	// Act
	await showTray(anExport(), { startedHere: true });

	// Assert
	expect(await screen.findByText("Exported zonal.nc")).toBeVisible();
	expect(downloads.map(({ url, fileName }) => ({ url, fileName }))).toEqual([
		{ url: "/api/exports/exp-1/file", fileName: "zonal.nc" },
	]);
	const tray = await openTray("Activity");
	expect(tray.getByText("zonal.nc")).toBeVisible();
	expect(tray.getByText(/^Exported · version 2 ·/)).toBeVisible();
	expect(tray.queryByRole("button", { name: "Download" })).toBeNull();
});

test("an export this tab started is saved here even when another tab stored its success first", async () => {
	// Arrange
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	await showTray(anExport(), { startedHere: true });
	await waitFor(() => expect(reads).toBe(1));
	current = finished({ status: "succeeded", has_file: true });
	act(() =>
		useExportTray.setState(({ entries }) => ({
			entries: entries.map((entry) => ({
				...entry,
				status: "succeeded",
				has_file: true,
				finished_at: new Date().toISOString(),
			})),
		})),
	);

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(1_000));

	// Assert
	expect(await screen.findByText("Exported zonal.nc")).toBeVisible();
	expect(downloads.map(({ url }) => url)).toEqual(["/api/exports/exp-1/file"]);
});

test("an export another tab started is not saved here when it succeeds, and offers Download", async () => {
	// Arrange
	current = finished({ status: "succeeded", has_file: true });

	// Act
	await showTray(anExport());

	// Assert
	const tray = await openTray("Activity");
	expect(await tray.findByRole("button", { name: "Download" })).toBeEnabled();
	expect(downloads).toEqual([]);
	expect(screen.queryByText("Exported zonal.nc")).toBeNull();
});

test("an export with no version number reads as exported, without one", async () => {
	// Arrange
	current = finished({ status: "succeeded", has_file: true });
	await showTray(anExport(), { startedHere: true, versionNumber: null });
	await screen.findByText("Exported zonal.nc");

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(tray.getByText(/^Exported · /)).not.toHaveTextContent("version");
});

test("an export that succeeds while no tab that started it watches offers Download while the file is there", async () => {
	// Arrange
	current = finished({ status: "succeeded", has_file: true });
	await showTray(current);
	const tray = await openTray("Activity");
	expect(
		await tray.findByText("Ready · finished while this tab was closed"),
	).toBeVisible();

	// Act
	await userEvent.click(await tray.findByRole("button", { name: "Download" }));

	// Assert
	expect(downloads.map(({ url, fileName }) => ({ url, fileName }))).toEqual([
		{ url: "/api/exports/exp-1/file", fileName: "zonal.nc" },
	]);
	expect(await tray.findByText(/^Exported · version 2 ·/)).toBeVisible();
	expect(tray.queryByRole("button", { name: "Download" })).toBeNull();
});

test("a saved export offers Export again, which exports the same version and format", async () => {
	// Arrange
	const sent: { url: string; name: string }[] = [];
	server.use(
		getExportNetworkMockHandler(({ request, params }) => {
			sent.push({ url: request.url, name: String(params.name) });
			return anExport({ id: "exp-2", status: "queued", started_at: null });
		}),
	);
	current = finished({ status: "succeeded", has_file: true });
	await showTray(anExport(), { startedHere: true });
	await screen.findByText("Exported zonal.nc");
	const tray = await openTray("Activity");
	expect(tray.queryByRole("button", { name: "Download" })).toBeNull();

	// Act
	await userEvent.click(
		await tray.findByRole("button", { name: "Export again" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			sent.map(({ url, name }) => ({
				name,
				params: Object.fromEntries(new URL(url).searchParams),
			})),
		).toEqual([
			{ name: "zonal", params: { format: "pypsa-netcdf", version: "v2" } },
		]),
	);
	expect(await tray.findByText(/^Waiting ·/)).toBeVisible();
	takeStarted("exp-2");
});

test("a running export the server no longer knows becomes a failed row with Export again, and this tab stops saving it", async () => {
	// Arrange
	server.use(
		http.get("*/exports/:id", () =>
			problem(404, "export-not-found", "No such export."),
		),
	);

	// Act
	await showTray(anExport(), { startedHere: true });

	// Assert
	const tray = await openTray("Activity: 1 failed");
	expect(
		tray.getByText("The export is no longer on the server."),
	).toBeVisible();
	expect(tray.getByRole("button", { name: "Export again" })).toBeVisible();
	expect(startedHere("exp-1")).toBe(false);
});

test("an export whose poll keeps failing says it cannot check, and Stop following drops it", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	server.use(
		http.get("*/exports/:id", () => new HttpResponse(null, { status: 503 })),
	);
	await showTray(anExport());

	// Act
	for (let i = 0; i < 3; i++)
		await act(async () => vi.advanceTimersByTimeAsync(1_000));

	// Assert
	const tray = await openTray("Activity: 1 running");
	expect(
		await tray.findByText("Can't check on this export. Trying again."),
	).toBeVisible();
	expect(tray.getByText(/^Last seen exporting, /)).toBeVisible();
	await userEvent.click(tray.getByRole("button", { name: "Stop following" }));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Activity" })).toBeVisible(),
	);
});

test("a poll that answers again after failures clears Can't check on an export", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	let failing = true;
	server.use(
		http.get("*/exports/:id", () =>
			failing
				? new HttpResponse(null, { status: 503 })
				: HttpResponse.json(current),
		),
	);
	await showTray(anExport());
	for (let i = 0; i < 3; i++)
		await act(async () => vi.advanceTimersByTimeAsync(1_000));
	const tray = await openTray("Activity: 1 running");
	await tray.findByText("Can't check on this export. Trying again.");

	// Act
	failing = false;
	await act(async () => vi.advanceTimersByTimeAsync(30_000));

	// Assert
	expect(await tray.findByText(/^Exporting ·/)).toBeVisible();
	expect(
		tray.queryByText("Can't check on this export. Trying again."),
	).toBeNull();
});

test("a poll that answers with the same body after failures clears Can't check on an export", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	let failing = false;
	server.use(
		http.get("*/exports/:id", () =>
			failing
				? new HttpResponse(null, { status: 503 })
				: HttpResponse.json(current),
		),
	);
	await showTray(anExport());
	const tray = await openTray("Activity: 1 running");
	await tray.findByText(/^Exporting ·/);
	failing = true;
	for (let i = 0; i < 3; i++)
		await act(async () => vi.advanceTimersByTimeAsync(1_000));
	await tray.findByText("Can't check on this export. Trying again.");

	// Act
	failing = false;
	await act(async () => vi.advanceTimersByTimeAsync(30_000));

	// Assert
	await waitFor(() =>
		expect(
			tray.queryByText("Can't check on this export. Trying again."),
		).toBeNull(),
	);
	expect(tray.getByRole("button", { name: "Cancel" })).toBeVisible();
});

test("an export that cannot be checked is polled at the lost interval, not every second", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	server.use(
		http.get("*/exports/:id", () => {
			reads += 1;
			return new HttpResponse(null, { status: 503 });
		}),
	);
	await showTray(anExport());
	for (let i = 0; i < 3; i++)
		await act(async () => vi.advanceTimersByTimeAsync(1_000));
	const tray = await openTray("Activity: 1 running");
	await tray.findByText("Can't check on this export. Trying again.");
	const lostAt = reads;

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(5_000));

	// Assert
	expect(reads).toBe(lostAt);
	await act(async () => vi.advanceTimersByTimeAsync(25_000));
	await waitFor(() => expect(reads).toBe(lostAt + 1));
});

test("a restored row says the file has gone when the server no longer holds it, and Export again exports the same version", async () => {
	// Arrange
	const sent: { url: string; name: string }[] = [];
	server.use(
		getExportNetworkMockHandler(({ request, params }) => {
			sent.push({ url: request.url, name: String(params.name) });
			return anExport({ id: "exp-2", status: "queued", started_at: null });
		}),
	);
	await showTray(finished({ status: "succeeded", has_file: true }));
	current = finished({ status: "succeeded", has_file: false });
	const tray = await openTray("Activity");
	expect(
		await tray.findByText("The file is no longer on the server."),
	).toBeVisible();
	expect(tray.queryByRole("button", { name: "Download" })).toBeNull();

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Export again" }));

	// Assert
	await waitFor(() =>
		expect(
			sent.map(({ url, name }) => ({
				name,
				params: Object.fromEntries(new URL(url).searchParams),
			})),
		).toEqual([
			{ name: "zonal", params: { format: "pypsa-netcdf", version: "v2" } },
		]),
	);
	expect(await tray.findByText(/^Waiting ·/)).toBeVisible();
	expect(tray.queryByText("The file is no longer on the server.")).toBeNull();
});

test("Clear finished removes a restored row the server no longer holds a file for", async () => {
	// Arrange
	await showTray(finished({ status: "succeeded", has_file: true }));
	current = finished({ status: "succeeded", has_file: false });
	const tray = await openTray("Activity");
	await tray.findByText("The file is no longer on the server.");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Clear finished" }));

	// Assert
	expect(tray.queryByText("The file is no longer on the server.")).toBeNull();
	expect(useExportTray.getState().entries).toEqual([]);
});

test("a restored row whose export the server no longer knows says the file has gone", async () => {
	// Arrange
	server.use(
		http.get("*/exports/:id", () =>
			problem(404, "export-not-found", "No such export."),
		),
	);
	await showTray(finished({ status: "succeeded", has_file: true }));

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(
		await tray.findByText("The file is no longer on the server."),
	).toBeVisible();
});

test("a restored row keeps Download disabled until the server says the file is still there", async () => {
	// Arrange
	server.use(http.get("*/exports/:id", () => delay("infinite")));
	await showTray(finished({ status: "succeeded", has_file: true }));

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(await tray.findByRole("button", { name: "Download" })).toBeDisabled();
	expect(tray.queryByText("The file is no longer on the server.")).toBeNull();
});

test("a restored row whose read fails for another reason still offers Download", async () => {
	// Arrange
	server.use(
		http.get("*/exports/:id", () => problem(500, "internal", "Broken.")),
	);
	await showTray(finished({ status: "succeeded", has_file: true }));

	// Act
	const tray = await openTray("Activity");

	// Assert
	await waitFor(() =>
		expect(tray.getByRole("button", { name: "Download" })).toBeEnabled(),
	);
	expect(tray.queryByText("The file is no longer on the server.")).toBeNull();
});

test.each<[ExportFailureReason, string]>([
	["network-file-unwritable", "PyPSA could not write this network to a file."],
	["out-of-memory", "The export ran out of memory."],
	["project-not-found", "The project was deleted while the export waited."],
	[
		"network-not-found",
		"The network was deleted or renamed while the export waited.",
	],
	["version-not-found", "The version was deleted while the export waited."],
	["unknown-file-format", "The server can no longer write this format."],
	["dispatch-error", "The server could not start the export. Try again."],
	["unknown", "The export failed. The server log says why."],
])(
	"a failed export for %s says why, and offers Export again",
	async (reason, words) => {
		// Arrange
		current = finished({
			status: "failed",
			failure_reason: reason,
			error: "Traceback the person never sees.",
		});
		await showTray(current);

		// Act
		const tray = await openTray("Activity: 1 failed");

		// Assert
		expect(tray.getByText(words)).toBeVisible();
		expect(tray.getByText("Exporting PyPSA NetCDF")).toBeVisible();
		expect(tray.queryByText("Traceback the person never sees.")).toBeNull();
		expect(tray.getByRole("button", { name: "Export again" })).toBeVisible();
	},
);

test("Clear finished drops finished exports and keeps a failed one", async () => {
	// Arrange
	useExportTray
		.getState()
		.track(finished({ id: "exp-ok", status: "cancelled" }), {
			title: "PyPSA NetCDF",
			version_number: 2,
		});
	current = finished({
		id: "exp-bad",
		name: "solved",
		status: "failed",
		failure_reason: "out-of-memory",
	});
	await showTray(current);
	const tray = await openTray("Activity: 1 failed");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Clear finished" }));

	// Assert
	expect(tray.queryByText("Cancelled")).toBeNull();
	expect(tray.getByText("The export ran out of memory.")).toBeVisible();
});

test("Clear finished keeps a finished export whose file is still to download", async () => {
	// Arrange
	useExportTray
		.getState()
		.track(finished({ id: "exp-ok", status: "cancelled" }), {
			title: "PyPSA NetCDF",
			version_number: 2,
		});
	current = finished({ status: "succeeded", has_file: true });
	await showTray(current);
	const tray = await openTray("Activity");
	await waitFor(() =>
		expect(tray.getByRole("button", { name: "Download" })).toBeEnabled(),
	);

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Clear finished" }));

	// Assert
	expect(tray.queryByText("Cancelled")).toBeNull();
	expect(tray.getByRole("button", { name: "Download" })).toBeVisible();
});

test("Download checks the file again, and shows it gone when it went after the row was drawn", async () => {
	// Arrange
	current = finished({ status: "succeeded", has_file: true });
	await showTray(current);
	const tray = await openTray("Activity");
	await waitFor(() =>
		expect(tray.getByRole("button", { name: "Download" })).toBeEnabled(),
	);
	current = finished({ status: "succeeded", has_file: false });

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Download" }));

	// Assert
	expect(
		await tray.findByText("The file is no longer on the server."),
	).toBeVisible();
	expect(downloads).toEqual([]);
	expect(useExportTray.getState().entries[0]?.saved).toBe(false);
});

test("an export this tab started is saved straight away while the window is hidden", async () => {
	// Arrange
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
	await showTray(anExport(), { startedHere: true });
	await waitFor(() => expect(reads).toBe(1));
	current = finished({ status: "succeeded", has_file: true });

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(1_000));

	// Assert
	await waitFor(() =>
		expect(downloads.map(({ url }) => url)).toEqual([
			"/api/exports/exp-1/file",
		]),
	);
});

test("a tracked export is read back from the browser's storage after a reload", async () => {
	// Arrange
	useExportTray
		.getState()
		.track(finished({ status: "succeeded", has_file: true }), {
			title: "PyPSA NetCDF",
			version_number: 2,
		});
	const stored = useExportTray.getState().entries;

	// Act
	vi.resetModules();
	const reloaded = await import("@/features/networks/use-export-tray");

	// Assert
	expect(reloaded.useExportTray.getState().entries).toEqual(stored);
	expect(stored).toEqual([
		expect.objectContaining({ id: "exp-1", title: "PyPSA NetCDF" }),
	]);
});

test("an export that succeeds in the tab that started it sends network_exported with its format", async () => {
	// Arrange
	const track = startUserpilot();
	current = finished({ status: "succeeded", has_file: true });

	// Act
	await showTray(anExport(), { startedHere: true });

	// Assert
	await screen.findByText("Exported zonal.nc");
	expect(track.mock.calls).toEqual([
		["network_exported", { format: "pypsa-netcdf" }],
	]);
});

test.each([
	[
		"fails",
		finished({ status: "failed", failure_reason: "network-file-unwritable" }),
		true,
	],
	[
		"another tab started succeeds",
		finished({ status: "succeeded", has_file: true }),
		false,
	],
])(
	"an export that %s sends no network_exported",
	async (_, end, startedHere) => {
		// Arrange
		const track = startUserpilot();
		current = end;

		// Act
		await showTray(anExport(), { startedHere });

		// Assert
		await waitFor(() => expect(reads).toBeGreaterThan(0));
		await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
		expect(track).not.toHaveBeenCalled();
	},
);
