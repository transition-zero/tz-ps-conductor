import { File as NodeFile } from "node:buffer";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getCancelImportMockHandler,
	getGetImportMockHandler,
	getGetImportResponseMock,
} from "@tz-ps-conductor/sdk/generated/imports/imports.msw";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getListAllNetworksMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import {
	rememberUpload,
	useImportTray,
} from "@/features/networks/use-import-tray";
import {
	MISALIGNED_SERIES,
	REFUSED_LINK_BUS,
	SKIPPED_ROW,
	UNREADABLE_WORDS,
	UNSHOWN_ERROR,
} from "@/test/import-messages";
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

const empty = { items: [], total: 0, limit: 0, offset: 0 };
const available = {
	is_available: true,
	reason: "configured",
	detail: "",
} as const;

function anImport(overrides: Partial<NetworkImport> = {}): NetworkImport {
	return getGetImportResponseMock({
		id: "imp-1",
		project: "vn",
		name: "SciGRID 2035",
		file_name: "scigrid_de.nc",
		status: "running",
		phase: "saving",
		submitted_at: new Date().toISOString(),
		started_at: new Date().toISOString(),
		finished_at: null,
		error: null,
		failure_reason: null,
		network: null,
		problems: [],
		warnings: [],
		dropped_warnings: 0,
		...overrides,
	});
}

// The place in front of the server's words, as a client renders one message.
const REFUSED_LINK_BUS_LINE = `Link 'l0' bus0: ${REFUSED_LINK_BUS.message}`;
const MISALIGNED_SERIES_LINE = `Generator p_max_pu: ${MISALIGNED_SERIES.message}`;

function deferred() {
	let settle: () => void = () => {};
	const promise = new Promise<void>((resolve) => {
		settle = resolve;
	});
	return { promise, settle };
}

function problem(status: number, slug: string, detail: string) {
	return HttpResponse.json(
		{ type: `/problems/${slug}`, status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

let current: NetworkImport;

beforeEach(() => {
	current = anImport();
	server.use(
		getGetCapabilitiesMockHandler(),
		getListRunsMockHandler(empty),
		getListAllNetworksMockHandler(empty),
		getListProjectsMockHandler(empty),
		getListNetworksMockHandler(empty),
		getGetImportMockHandler(() => current),
	);
});

afterEach(() => {
	vi.useRealTimers();
});

async function showTray(...imports: NetworkImport[]) {
	for (const imported of imports) useImportTray.getState().track(imported);
	await renderWithRouter({ initialLocation: "/" });
}

const trayPoll = () => act(() => vi.advanceTimersByTimeAsync(5_000));

async function openTray(name: RegExp | string) {
	await userEvent.click(await screen.findByRole("button", { name }));
	return within(await screen.findByRole("dialog", { name: "Activity" }));
}

test("a running import shows in the top bar, and the popover names its step", async () => {
	// Arrange
	await showTray(anImport());

	// Act
	const tray = await openTray("Activity: 1 running");

	// Assert
	expect(
		screen.getByRole("button", { name: "Activity: 1 running" }),
	).toHaveTextContent("1");
	expect(tray.getByText("· 1 running")).toBeVisible();
	expect(tray.getByText("SciGRID 2035")).toBeVisible();
	expect(tray.getByText(/Saving components/)).toBeVisible();
	expect(tray.getByText(/· into vn$/)).toBeVisible();
});

test("Cancel cancels the import, drops it from the tray and sends network_imported as cancelled once", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getCancelImportMockHandler(() =>
			anImport({ status: "cancelled", framework: "calliope" }),
		),
	);
	await showTray(anImport());
	const tray = await openTray("Activity: 1 running");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Cancel" }));

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Activity" })).toBeVisible(),
	);
	expect(
		track.mock.calls.filter(([event]) => event === "network_imported"),
	).toHaveLength(1);
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "calliope",
		outcome: "cancelled",
	});
});

test("a cancel refused as import-finished shows the import as it ended", async () => {
	// Arrange
	server.use(
		http.post("*/imports/:id\\:cancel", () =>
			problem(409, "import-finished", "The import has finished."),
		),
	);
	await showTray(anImport());
	const tray = await openTray("Activity: 1 running");
	current = anImport({
		status: "failed",
		error: UNSHOWN_ERROR,
		problems: [REFUSED_LINK_BUS],
	});

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Cancel" }));

	// Assert
	expect(await tray.findByText(REFUSED_LINK_BUS_LINE)).toBeVisible();
	expect(tray.queryByText("The import failed.")).toBeNull();
	expect(tray.getByRole("button", { name: "Try another file" })).toBeVisible();
});

test("a failed row lists every place the file was refused at, and never the server's listing", async () => {
	// Arrange
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "invalid-network-values",
		error: UNSHOWN_ERROR,
		problems: [REFUSED_LINK_BUS, MISALIGNED_SERIES],
	});
	await showTray(current);

	// Act
	const tray = await openTray("Activity: 1 failed");

	// Assert
	expect(await tray.findByText(MISALIGNED_SERIES_LINE)).toBeVisible();
	expect(tray.getByText(REFUSED_LINK_BUS_LINE)).toBeVisible();
	expect(tray.queryByText(UNSHOWN_ERROR)).toBeNull();
	expect(tray.queryByText("The import failed.")).toBeNull();
});

test("a failed row whose import located nothing shows the server's words with a way to copy them", async () => {
	// Arrange
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "network-file-unreadable",
		load_failure_reason: "unreadable_content",
		error: UNREADABLE_WORDS,
		problems: [],
	});
	await showTray(current);

	// Act
	const tray = await openTray("Activity: 1 failed");

	// Assert
	expect(await tray.findByText(UNREADABLE_WORDS)).toBeVisible();
	expect(tray.getByRole("button", { name: "Copy the error" })).toBeVisible();
	expect(tray.getByRole("button", { name: "Choose format" })).toBeVisible();
});

test("a failed row keeps the import's warnings in a part that starts closed", async () => {
	// Arrange
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "invalid-network-values",
		error: UNSHOWN_ERROR,
		problems: [REFUSED_LINK_BUS],
		warnings: [SKIPPED_ROW],
	});
	await showTray(current);
	const tray = await openTray("Activity: 1 failed");
	const warning = () => tray.queryByText(`Carrier: ${SKIPPED_ROW.message}`);
	const fold = await tray.findByRole("button", { name: "1 warning" });
	expect(warning()).toBeNull();

	// Act
	await userEvent.click(fold);

	// Assert
	expect(warning()).toBeVisible();
});

test("a failed row another tab ended reads the import again, not the record this tab last held", async () => {
	// Arrange
	let reads = 0;
	server.use(
		getGetImportMockHandler(() => {
			reads += 1;
			return current;
		}),
	);
	await showTray(current);
	// The record this tab holds is the import as it was still running.
	await waitFor(() => expect(reads).toBe(1));
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "invalid-network-values",
		error: UNSHOWN_ERROR,
		problems: [REFUSED_LINK_BUS],
		warnings: [SKIPPED_ROW],
	});
	act(() => useImportTray.getState().update(current));

	// Act
	const tray = await openTray("Activity: 1 failed");

	// Assert
	expect(await tray.findByText(REFUSED_LINK_BUS_LINE)).toBeVisible();
	expect(await tray.findByRole("button", { name: "1 warning" })).toBeVisible();
	expect(tray.queryByText("The import failed.")).toBeNull();
	expect(reads).toBe(2);
});

test("a failed row the server cannot answer for falls back to the stored problem", async () => {
	// Arrange
	let reads = 0;
	server.use(
		http.get("*/imports/:id", () => {
			reads += 1;
			return problem(503, "unavailable", "Try again later.");
		}),
	);
	await showTray(
		anImport({
			status: "failed",
			finished_at: new Date().toISOString(),
			failure_reason: "invalid-network-values",
			error: UNSHOWN_ERROR,
			problems: [REFUSED_LINK_BUS, MISALIGNED_SERIES],
		}),
	);

	// Act
	const tray = await openTray("Activity: 1 failed");

	// Assert
	await waitFor(() => expect(reads).toBe(1));
	expect(tray.getByText(REFUSED_LINK_BUS_LINE)).toBeVisible();
	expect(tray.queryByText(MISALIGNED_SERIES_LINE)).toBeNull();
	expect(tray.queryByText(UNSHOWN_ERROR)).toBeNull();
});

test("an import that fails is counted as failed, and toasts", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	await showTray(anImport());
	current = anImport({
		status: "failed",
		failure_reason: "network-file-unreadable",
		error: "Not a PyPSA file.",
	});

	// Act
	await trayPoll();

	// Assert
	expect(await screen.findByText("Couldn't import SciGRID 2035")).toBeVisible();
	const tray = await openTray("Activity: 1 failed");
	expect(tray.getByRole("button", { name: "Choose format" })).toBeVisible();
	await userEvent.click(tray.getByRole("button", { name: "Dismiss" }));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Activity" })).toBeVisible(),
	);
});

test("a success stays in the tray until dismissed", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	await showTray(anImport());
	current = anImport({
		status: "succeeded",
		finished_at: new Date().toISOString(),
	});
	await trayPoll();

	// Act
	const tray = await openTray("Activity");

	// Assert
	expect(tray.getByText("Imported SciGRID 2035")).toBeVisible();
	expect(tray.getByRole("button", { name: "Open" })).toBeVisible();
	await userEvent.click(tray.getByRole("button", { name: "Dismiss" }));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Activity" })).toBeVisible(),
	);
});

test("Open in the tray draws no network while the read is held, then Page not found", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	const asked = deferred();
	const held = deferred();
	onTestFinished(() => held.settle());
	server.use(
		getGetNetworkMockHandler(async () => {
			asked.settle();
			await held.promise;
			throw problem(404, "network-not-found", "No such network.");
		}),
	);
	await showTray(anImport());
	// The import holds the network it wrote, and the tray can open it long after a delete.
	current = anImport({
		status: "succeeded",
		finished_at: new Date().toISOString(),
		network: getGetNetworkResponseMock({
			project: "vn",
			name: "SciGRID 2035",
		}),
	});
	await trayPoll();
	const tray = await openTray("Activity");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Open" }));
	await asked.promise;
	await act(async () => {});

	// Assert
	expect(
		screen.queryByRole("heading", { level: 1, name: "SciGRID 2035" }),
	).toBeNull();
	held.settle();
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("after three failed checks the entry says it cannot check, and Stop following drops it", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	server.use(
		http.get("*/imports/:id", () => new HttpResponse(null, { status: 503 })),
	);
	await showTray(anImport());

	// Act
	await trayPoll();
	await trayPoll();
	await trayPoll();

	// Assert
	const tray = await openTray("Activity: 1 running");
	expect(
		await tray.findByText("Can't check on this import. Trying again."),
	).toBeVisible();
	expect(tray.getByText(/^Last seen saving components/)).toBeVisible();
	await userEvent.click(tray.getByRole("button", { name: "Stop following" }));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Activity" })).toBeVisible(),
	);
});

test("an import the server no longer knows is dropped", async () => {
	// Arrange
	server.use(
		http.get("*/imports/:id", () =>
			problem(404, "import-not-found", "No such import."),
		),
	);

	// Act
	await showTray(anImport());

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Activity" })).toBeVisible(),
	);
});

test("a 404 that is not import-not-found keeps the entry", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	server.use(
		http.get("*/imports/:id", () =>
			problem(404, "not-found", "Nothing at this address."),
		),
	);
	await showTray(anImport());

	// Act
	await trayPoll();

	// Assert
	expect(
		screen.getByRole("button", { name: "Activity: 1 running" }),
	).toBeVisible();
});

test("a check that answers again after failures clears Can't check", async () => {
	// Arrange
	vi.useFakeTimers({
		shouldAdvanceTime: true,
		toFake: ["setInterval", "clearInterval"],
	});
	let failing = true;
	server.use(
		http.get("*/imports/:id", () =>
			failing
				? new HttpResponse(null, { status: 503 })
				: HttpResponse.json(current),
		),
	);
	await showTray(anImport());
	await trayPoll();
	await trayPoll();
	await trayPoll();
	const tray = await openTray("Activity: 1 running");
	await tray.findByText("Can't check on this import. Trying again.");

	// Act
	failing = false;
	await act(async () => vi.advanceTimersByTimeAsync(30_000));

	// Assert
	expect(await tray.findByText(/Saving components/)).toBeVisible();
	expect(
		tray.queryByText("Can't check on this import. Trying again."),
	).toBeNull();
});

test("Import as sends the file again under a free name and follows the new import", async () => {
	// Arrange
	let sent: URLSearchParams | undefined;
	server.use(
		getListNetworksMockHandler({
			...empty,
			items: [
				getGetNetworkResponseMock({ project: "vn", name: "SciGRID 2035" }),
			],
		}),
		http.post("*/projects/:project/networks\\:import", ({ request }) => {
			sent = new URL(request.url).searchParams;
			return HttpResponse.json(
				anImport({ id: "imp-2", name: "SciGRID 2035 2", status: "queued" }),
				{ status: 202 },
			);
		}),
	);
	const failed = anImport({
		status: "failed",
		failure_reason: "network-exists",
		error: "A network called SciGRID 2035 already exists.",
	});
	rememberUpload(failed.id, {
		file: new File(["netcdf"], "scigrid_de.nc"),
		format: "pypsa-netcdf",
		framework: "pypsa",
	});
	await showTray(failed);
	const tray = await openTray("Activity: 1 failed");

	// Act
	await userEvent.click(
		await tray.findByRole("button", { name: "Import as SciGRID 2035 2" }),
	);

	// Assert
	expect(
		await screen.findByRole("button", { name: "Activity: 1 running" }),
	).toBeVisible();
	expect(sent?.get("name")).toBe("SciGRID 2035 2");
	expect(sent?.get("format")).toBe("pypsa-netcdf");
});

test("Choose format reopens the Import dialog with the same file", async () => {
	// Arrange
	const failed = anImport({
		status: "failed",
		failure_reason: "network-file-unreadable",
		error: "Not a PyPSA file.",
	});
	rememberUpload(failed.id, {
		file: new File(["netcdf"], "scigrid_de.nc"),
		format: "pypsa-netcdf",
		framework: "pypsa",
	});
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await showTray(failed);
	const tray = await openTray("Activity: 1 failed");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Choose format" }));

	// Assert
	const dialog = await screen.findByRole("dialog", {
		name: "New network",
	});
	expect(within(dialog).getByText("scigrid_de.nc")).toBeVisible();
	expect(within(dialog).getByRole("textbox", { name: "Name" })).toHaveValue(
		"SciGRID 2035",
	);
});

test("Import as stays disabled while it uploads the file again", async () => {
	// Arrange
	let accept = () => {};
	const accepted = new Promise<void>((resolve) => {
		accept = resolve;
	});
	server.use(
		getListNetworksMockHandler({
			...empty,
			items: [
				getGetNetworkResponseMock({ project: "vn", name: "SciGRID 2035" }),
			],
		}),
		http.post("*/projects/:project/networks\\:import", async () => {
			await accepted;
			return HttpResponse.json(
				anImport({ id: "imp-2", name: "SciGRID 2035 2", status: "queued" }),
				{ status: 202 },
			);
		}),
	);
	const failed = anImport({
		status: "failed",
		failure_reason: "network-exists",
	});
	rememberUpload(failed.id, {
		file: new NodeFile(["netcdf"], "scigrid_de.nc") as File,
		format: "pypsa-netcdf",
		framework: "pypsa",
	});
	await showTray(failed);
	const tray = await openTray("Activity: 1 failed");

	const importAs = await tray.findByRole("button", {
		name: "Import as SciGRID 2035 2",
	});
	await waitFor(() => expect(importAs).toBeEnabled());

	// Act
	await userEvent.click(importAs);

	// Assert
	await waitFor(() =>
		expect(
			tray.getByRole("button", { name: "Import as SciGRID 2035 2" }),
		).toBeDisabled(),
	);
	accept();
	expect(
		await screen.findByRole("button", { name: "Activity: 1 running" }),
	).toBeVisible();
});

test("after a reload, Import as asks for the file again under the free name", async () => {
	// Arrange
	server.use(
		getListNetworksMockHandler({
			...empty,
			items: [
				getGetNetworkResponseMock({ project: "vn", name: "SciGRID 2035" }),
			],
		}),
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await showTray(
		anImport({ status: "failed", failure_reason: "network-exists" }),
	);
	const tray = await openTray("Activity: 1 failed");

	// Act
	await userEvent.click(
		await tray.findByRole("button", { name: "Import as SciGRID 2035 2" }),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(dialog.getByText(/Drop scigrid_de\.nc here again/)).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
		"SciGRID 2035 2",
	);
});

test("after a reload, Choose format asks for the same file again", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await showTray(
		anImport({
			status: "failed",
			failure_reason: "network-file-unreadable",
			error: "Not a PyPSA file.",
		}),
	);
	const tray = await openTray("Activity: 1 failed");

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Choose format" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(dialog.getByText(/Drop scigrid_de\.nc here again/)).toBeVisible();
});

test("Try another file reopens the dialog with the name and project, and keeps the entry until the new import is accepted", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
		getListProjectsMockHandler({
			...empty,
			items: [getGetProjectResponseMock({ name: "vn" })],
			total: 1,
		}),
		getGetCapabilitiesMockHandler({
			network_history: available,
			run_measures: available,
			workflow_runs: { is_available: true, reason: "configured", detail: "" },
			mcp_server: { ...available, allows_deletes: false },
			network_files: {
				...available,
				formats: [
					{
						format: "pypsa-netcdf",
						framework: "PyPSA",
						title: "PyPSA NetCDF",
						file_extension: ".nc",
						can_import: true,
						can_export: true,
					},
				],
			},
		}),
		http.post("*/projects/:project/networks\\:import", () =>
			HttpResponse.json(
				anImport({ id: "imp-2", status: "queued", phase: null }),
				{ status: 202 },
			),
		),
	);
	await showTray(
		anImport({
			status: "failed",
			failure_reason: "dispatch-error",
			error: "The worker stopped.",
		}),
	);
	const tray = await openTray("Activity: 1 failed");
	await userEvent.click(tray.getByRole("button", { name: "Try another file" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
		"SciGRID 2035",
	);
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"vn",
	);
	expect(useImportTray.getState().entries.map((entry) => entry.id)).toEqual([
		"imp-1",
	]);

	// Act
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!input) throw new Error("No file input");
	await userEvent.upload(input, new File(["netcdf"], "other.nc"));
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Import network" }),
		).toBeEnabled(),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	await waitFor(() =>
		expect(useImportTray.getState().entries.map((entry) => entry.id)).toEqual([
			"imp-2",
		]),
	);
});

test("Import as refused by the server sends network_imported as failed with the problem's slug", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		getListNetworksMockHandler({
			...empty,
			items: [
				getGetNetworkResponseMock({ project: "vn", name: "SciGRID 2035" }),
			],
		}),
		http.post("*/projects/:project/networks\\:import", () =>
			problem(503, "storage-unavailable", "Storage is down."),
		),
	);
	const failed = anImport({
		status: "failed",
		failure_reason: "network-exists",
		error: "A network called SciGRID 2035 already exists.",
	});
	rememberUpload(failed.id, {
		file: new File(["netcdf"], "scigrid_de.nc"),
		format: "pypsa-netcdf",
		framework: "pypsa",
	});
	await showTray(failed);
	const tray = await openTray("Activity: 1 failed");

	// Act
	await userEvent.click(
		await tray.findByRole("button", { name: "Import as SciGRID 2035 2" }),
	);

	// Assert
	await screen.findByText("Storage is down.");
	expect(
		track.mock.calls.filter(([event]) => event === "network_imported"),
	).toHaveLength(1);
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "failed",
		reason: "storage-unavailable",
	});
});
