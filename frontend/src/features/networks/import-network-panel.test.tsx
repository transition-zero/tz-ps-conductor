import { File as NodeFile } from "node:buffer";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import { getGetImportQueryKey } from "@tz-ps-conductor/sdk/generated/imports/imports";
import {
	getCancelImportMockHandler,
	getGetImportMockHandler,
	getGetImportResponseMock,
	getImportNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/imports/imports.msw";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getGetNetworkSnapshotWeightingsMockHandler,
	getGetNetworkVersionMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getCreateProjectMockHandler,
	getGetProjectResponseMock,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworkComponentTypesMockHandler,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { getListRunsMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { delay, HttpResponse, http } from "msw";
import {
	afterEach,
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from "vitest";
import { useImportQueue } from "@/features/networks/use-import-queue";
import {
	readStoredImports,
	useImportTray,
} from "@/features/networks/use-import-tray";
import { useNewNetwork } from "@/features/networks/use-new-network";
import {
	keptWarnings,
	MAX_KEPT_WARNINGS,
	REFUSED_LINK_BUS,
	SKIPPED_ROW,
	STRUCTURED_TIMESTEPS,
	UNREADABLE_WORDS,
	UNSHOWN_ERROR,
	VALUE_LEFT_OUT,
} from "@/test/import-messages";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	cleanup,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const empty = { items: [], total: 0, limit: 0, offset: 0 };

function listProjects(names: string[]) {
	return http.get("*/projects", () => {
		const items = names.map((name, i) =>
			getGetProjectResponseMock({
				name,
				network_count: 1,
				last_updated_at: new Date(Date.now() - i * 60_000).toISOString(),
			}),
		);
		return HttpResponse.json({ ...empty, items, total: items.length });
	});
}

function listAllNetworks(total: number) {
	return http.get("*/networks", ({ request }) => {
		if (new URL(request.url).pathname.includes("/projects/")) return;
		return HttpResponse.json({ ...empty, total });
	});
}

function listNetworksOf(held: Record<string, string[]>) {
	return getListNetworksMockHandler(({ params }) => ({
		...empty,
		items: (held[String(params.project)] ?? []).map((name) =>
			getGetNetworkResponseMock({ name, project: String(params.project) }),
		),
	}));
}

function problem(status: number, slug: string, detail: string) {
	return HttpResponse.json(
		{ type: `/problems/${slug}`, status, detail },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}

function anImport(overrides: Partial<NetworkImport>): NetworkImport {
	return getGetImportResponseMock({
		id: "imp-1",
		project: "vn",
		name: "scigrid-de 2",
		framework: "pypsa",
		file_name: "scigrid-de.nc",
		format: "pypsa-netcdf",
		submitted_at: "2026-11-25T09:00:00Z",
		status: "queued",
		phase: null,
		started_at: null,
		finished_at: null,
		error: null,
		failure_reason: null,
		load_failure_reason: null,
		network: null,
		problems: [],
		warnings: [],
		dropped_warnings: 0,
		...overrides,
	});
}

const succeeded = (
	counts = { buses: 585, lines: 852, snapshots: 24 },
	overrides: Partial<NetworkImport> = {},
) =>
	anImport({
		status: "succeeded",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		network: getGetNetworkResponseMock({
			project: "vn",
			name: "scigrid-de 2",
			component_counts: { buses: counts.buses, lines: counts.lines },
			timesteps: Array.from({ length: counts.snapshots }, (_, i) => `t${i}`),
		}),
		...overrides,
	});

const leftOut = (n: number) =>
	Array.from({ length: n }, (_, i) => ({ ...VALUE_LEFT_OUT, name: `g${i}` }));

let current: NetworkImport;

const available = {
	is_available: true,
	reason: "configured",
	detail: "",
} as const;
const importsPyPSANetCDF = getGetCapabilitiesMockHandler({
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
});

beforeEach(() => {
	overviewReads();
	current = anImport({});
	server.use(
		importsPyPSANetCDF,
		getListRunsMockHandler(empty),
		listAllNetworks(3),
		listProjects(["vn", "gb"]),
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
		getListFrameworkComponentTypesMockHandler({ items: [] }),
		listNetworksOf({ vn: ["scigrid-de"] }),
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
			}),
		),
		getImportNetworkMockHandler(() => current),
		getGetImportMockHandler(() => current),
		getListNetworkVersionsMockHandler(empty),
		getGetNetworkSnapshotWeightingsMockHandler(),
		getGetNetworkVersionMockHandler(),
	);
});

// jsdom runs animation frames on one interval it starts only once; started under fake
// timers, it dies with them and no later frame fires, so Base UI menus never open.
afterEach(async () => {
	cleanup();
	if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(20);
	vi.useRealTimers();
});

const ncFile = (name = "scigrid-de.nc", size?: number) => {
	const file = new File(["netcdf"], name);
	if (size !== undefined) Object.defineProperty(file, "size", { value: size });
	return file;
};

async function openDialog() {
	const rendered = await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", {
			name: "More ways to create a network",
		}),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import a network…" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	return { ...rendered, dialog };
}

const fileInput = () => {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	if (!input) throw new Error("No file input");
	return input;
};

async function chooseFile(
	dialog: ReturnType<typeof within>,
	file: File = ncFile(),
) {
	await userEvent.upload(fileInput(), file);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toBeEnabled(),
	);
}

async function startImport() {
	const opened = await openDialog();
	await chooseFile(opened.dialog);
	await userEvent.click(
		opened.dialog.getByRole("button", { name: "Import network" }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Importing scigrid-de 2" }),
	);
	return { ...opened, dialog };
}

const currentStep = (dialog: ReturnType<typeof within>) =>
	dialog.getByRole("listitem", { current: "step" });

const poll = () => act(() => vi.advanceTimersByTimeAsync(1_000));
const trayPoll = () => act(() => vi.advanceTimersByTimeAsync(5_000));

const pathOf = (router: { history: { location: { pathname: string } } }) =>
	decodeURIComponent(router.history.location.pathname);

test("a chosen file is named for its stem, made unique in the project updated last", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await chooseFile(dialog);

	// Assert
	expect(dialog.getByText("scigrid-de.nc")).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
		"scigrid-de 2",
	);
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"vn",
	);
	expect(dialog.getByRole("button", { name: "Import network" })).toBeEnabled();
});

test("a file that is not .nc is refused on the file card", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	fireEvent.change(fileInput(), { target: { files: [ncFile("grid.csv")] } });

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"grid.csv is not a .nc file.",
	);
	expect(dialog.getByRole("button", { name: "Import network" })).toBeDisabled();
});

test("a file over 4 GiB is refused on the file card", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await chooseFile(dialog, ncFile("big.nc", 2 ** 32 + 1));

	// Assert
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"The file is larger than 4 GiB, the most the server takes.",
	);
	expect(dialog.getByRole("button", { name: "Import network" })).toBeDisabled();
});

test("the steps follow the import, and success opens the network", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let sent: URLSearchParams | undefined;
	server.use(
		getImportNetworkMockHandler(({ request }) => {
			sent = new URL(request.url).searchParams;
			return current;
		}),
	);
	const { dialog, router } = await startImport();
	expect(sent?.get("name")).toBe("scigrid-de 2");
	expect(sent?.get("format")).toBe("pypsa-netcdf");
	expect(currentStep(dialog)).toHaveTextContent("Waiting");

	// Act
	current = anImport({ status: "running", phase: "reading" });
	await poll();
	const reading = currentStep(dialog).textContent;
	current = anImport({ status: "running", phase: "saving" });
	await poll();
	const saving = currentStep(dialog).textContent;
	current = succeeded();
	await poll();

	// Assert
	expect(reading).toContain("Reading the file");
	expect(saving).toContain("Saving components");
	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/vn/networks/scigrid-de 2"),
	);
	expect(
		screen.queryByRole("dialog", { name: "Importing scigrid-de 2" }),
	).toBeNull();
});

test("an imported network's page opens while the read of that network is still in flight", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	onTestFinished(() => release());
	server.use(
		getGetNetworkMockHandler(async ({ params }) => {
			const name = String(params.name);
			if (name === "scigrid-de 2") await held;
			return getGetNetworkResponseMock({
				project: String(params.project),
				name,
				description: "Saved since the import",
			});
		}),
	);
	const { router } = await startImport();

	// Act
	current = succeeded(undefined, {
		network: getGetNetworkResponseMock({
			project: "vn",
			name: "scigrid-de 2",
			description: "As the import wrote it",
		}),
	});
	await poll();

	// Assert
	// The header is drawn again once this tab is told it writes the draft.
	await waitFor(() =>
		expect(
			screen.getByRole("heading", { level: 1, name: "scigrid-de 2" }),
		).toBeVisible(),
	);
	expect(pathOf(router)).toBe("/projects/vn/networks/scigrid-de 2");
	expect(screen.getByText("As the import wrote it")).toBeVisible();
	release();
	// The header redraw can replace the node findByText returned, so look it up afresh on each try.
	await waitFor(() =>
		expect(screen.getByText("Saved since the import")).toBeVisible(),
	);
});

test("a failed read of the network an import opened replaces the page with the error", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const reported = vi.spyOn(console, "error").mockImplementation(() => {});
	onTestFinished(() => reported.mockRestore());
	const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
	onTestFinished(() => warned.mockRestore());
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			problem(500, "internal", "The stored network cannot be read."),
		),
	);
	const { router } = await startImport();

	// Act
	current = succeeded(undefined, {
		network: getGetNetworkResponseMock({
			project: "vn",
			name: "scigrid-de 2",
			description: "As the import wrote it",
		}),
	});
	await poll();

	// Assert
	expect(
		await screen.findByRole("heading", {
			name: "This page could not be loaded",
		}),
	).toBeVisible();
	expect(screen.getByText("The stored network cannot be read.")).toBeVisible();
	expect(pathOf(router)).toBe("/projects/vn/networks/scigrid-de 2");
	expect(screen.queryByText("As the import wrote it")).toBeNull();
});

test("a finished import forgets what was cached under its name", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { queryClient } = await startImport();
	const stale = ["/projects/vn/networks/scigrid-de 2/versions"];
	queryClient.setQueryData(stale, "old");

	// Act
	current = succeeded();
	await poll();

	// Assert
	await waitFor(() => expect(queryClient.getQueryData(stale)).not.toBe("old"));
});

test("the dialog lists the three steps of the import", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	current = anImport({ status: "running", phase: "reading" });

	// Act
	const { dialog } = await startImport();

	// Assert
	expect(dialog.getAllByRole("listitem")).toHaveLength(3);
});

test("Cancel import cancels it, and the dialog reads Import cancelled", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let cancelled: string | undefined;
	server.use(
		getCancelImportMockHandler(({ params }) => {
			cancelled = String(params.id);
			current = anImport({
				status: "cancelled",
				finished_at: new Date().toISOString(),
			});
			return current;
		}),
	);
	current = anImport({ status: "running", phase: "reading" });
	await startImport();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Cancel import" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import cancelled" }),
	);
	expect(cancelled).toBe("imp-1");
	expect(
		dialog.getByRole("button", { name: "Choose another file" }),
	).toBeVisible();
});

test("a cancel refused as import-finished shows the reason as received, and the dialog keeps importing", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	server.use(
		http.post("*/imports/:id\\:cancel", () =>
			problem(
				409,
				"import-finished",
				"The network was changed after the import saved it, so it stays.",
			),
		),
	);
	current = anImport({ status: "running", phase: "saving" });
	await startImport();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Cancel import" }));

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Importing scigrid-de 2" }),
	);
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The network was changed after the import saved it, so it stays.",
	);
	expect(currentStep(dialog)).toHaveTextContent("Saving components");
});

test("a failed import shows its reason as received, and Choose another file starts over", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { dialog: importing } = await startImport();
	expect(importing.getByText("Waiting")).toBeVisible();

	// Act
	current = anImport({
		status: "failed",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		failure_reason: "network-file-unreadable",
		load_failure_reason: "unreadable_content",
		error: UNREADABLE_WORDS,
	});
	await poll();

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Could not import scigrid-de 2",
		}),
	);
	expect(dialog.getByRole("alert")).toHaveTextContent(UNREADABLE_WORDS);
	await userEvent.click(
		dialog.getByRole("button", { name: "Choose another file" }),
	);
	expect(
		await screen.findByRole("dialog", { name: "New network" }),
	).toHaveTextContent("Drop a network file here");
});

test("a name taken while the import waited returns to the file with the message under Name", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "network-exists",
		error: "network already exists for project 'vn', name 'scigrid-de 2'",
	});
	await poll();

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	const name = dialog.getByRole("textbox", { name: "Name" });
	expect(name).toHaveValue("scigrid-de 2");
	expect(name).toHaveAccessibleDescription(
		"A network of that name is already in this project.",
	);
	expect(dialog.getByText("scigrid-de.nc")).toBeVisible();
});

test("opening on Import puts focus on the drop zone", async () => {
	// Act
	const { dialog } = await openDialog();

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: /Drop a network file here/ }),
		).toHaveFocus(),
	);
});

test("a name the upload is refused for shows under Name", async () => {
	// Arrange
	server.use(
		http.post("*/projects/:project/networks\\:import", () =>
			problem(409, "network-exists", "That name is taken."),
		),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("textbox", { name: "Name" }),
		).toHaveAccessibleDescription(
			"A network of that name is already in this project.",
		),
	);
});

test("a name the upload is refused for stays refused after a switch to Blank", async () => {
	// Arrange
	const held = { vn: ["scigrid-de"] };
	server.use(
		listNetworksOf(held),
		http.post("*/projects/:project/networks\\:import", () => {
			held.vn.push("scigrid-de 2");
			return problem(409, "network-exists", "That name is taken.");
		}),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toBeInvalid(),
	);

	// Act
	await userEvent.click(dialog.getByRole("tab", { name: "Blank" }));

	// Assert
	await waitFor(() => expect(dialog.getAllByRole("tabpanel")).toHaveLength(1));
	await waitFor(() =>
		expect(
			dialog.getByRole("textbox", { name: "Name" }),
		).toHaveAccessibleDescription(
			"A network of that name is already in this project.",
		),
	);
	expect(dialog.getByRole("button", { name: "Create network" })).toBeDisabled();
});

test("any other upload refusal shows its detail above the footer", async () => {
	// Arrange
	server.use(
		http.post("*/projects/:project/networks\\:import", () =>
			problem(413, "file-too-large", "The file is over the server's limit."),
		),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The file is over the server's limit.",
	);
});

test("Continue in background closes the dialog, and success then toasts with Open", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { router } = await startImport();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	expect(
		screen.queryByRole("button", { name: "Continue in background" }),
	).toBeNull();
	current = succeeded();
	await trayPoll();

	// Assert
	expect(await screen.findByText("Imported scigrid-de 2")).toBeVisible();
	expect(
		screen.getByText("585 buses · 852 lines · 24 snapshots"),
	).toBeVisible();
	expect(pathOf(router)).toBe("/");
	await userEvent.click(screen.getByRole("button", { name: "Open" }));
	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/vn/networks/scigrid-de 2"),
	);
	await waitFor(() =>
		expect(
			screen.getByRole("heading", { level: 1, name: "scigrid-de 2" }),
		).toBeVisible(),
	);
});

test("an import sent to the background from a missing page still toasts after leaving it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { router } = await renderWithRouter({
		initialLocation: "/does-not-exist",
	});
	act(() => useNewNetwork.getState().open("import"));
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await chooseFile(dialog);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	await userEvent.click(
		await screen.findByRole("button", { name: "Continue in background" }),
	);

	// Act
	await act(async () => router.navigate({ to: "/" }));
	current = succeeded();
	await trayPoll();

	// Assert
	expect(await screen.findByText("Imported scigrid-de 2")).toBeVisible();
});

test("Escape during an import closes the dialog and the import carries on", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Importing scigrid-de 2" }),
		).toBeNull(),
	);
	current = succeeded();
	await trayPoll();

	// Assert
	expect(await screen.findByText("Imported scigrid-de 2")).toBeVisible();
});

test("an import that succeeds as the dialog closes is left to the background", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { router } = await startImport();
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getGetImportMockHandler(async () => {
			await answered;
			return current;
		}),
	);
	await poll();
	current = succeeded();

	// Act
	fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
	answer();
	await poll();

	// Assert
	expect(await screen.findByText("Imported scigrid-de 2")).toBeVisible();
	await poll();
	expect(screen.getAllByText("Imported scigrid-de 2")).toHaveLength(1);
	expect(screen.getByRole("button", { name: "Open" })).toBeVisible();
	expect(pathOf(router)).toBe("/");
});

test("a description and a new project go with the import", async () => {
	// Arrange
	let sent: URLSearchParams | undefined;
	let made: string | undefined;
	server.use(
		getImportNetworkMockHandler(({ request }) => {
			sent = new URL(request.url).searchParams;
			return current;
		}),
		getCreateProjectMockHandler(async ({ request }) => {
			made = (await request.json()).name;
			return getGetProjectResponseMock({ name: made });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "New project" }),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Add description" }),
	);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Description (optional)" }),
		"From the 2030 study",
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	await waitFor(() =>
		expect(sent?.get("description")).toBe("From the 2030 study"),
	);
	expect(made).toBe("Project 1");
	expect(sent?.get("name")).toBe("scigrid-de");
});

test("a count of one reads in the singular", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);

	// Act
	current = succeeded({ buses: 1, lines: 1, snapshots: 1 });
	await trayPoll();

	// Assert
	expect(await screen.findByText("1 bus · 1 line · 1 snapshot")).toBeVisible();
});

test("a name taken while the import waited stays as submitted when the listing then holds it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	server.use(listNetworksOf({ vn: ["scigrid-de", "scigrid-de 2"] }));
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "network-exists",
		error: "network already exists for project 'vn', name 'scigrid-de 2'",
	});
	await poll();

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	const name = dialog.getByRole("textbox", { name: "Name" });
	await waitFor(() =>
		expect(name).toHaveAccessibleDescription(
			"A network of that name is already in this project.",
		),
	);
	expect(name).toHaveValue("scigrid-de 2");
});

test("a name the upload is refused for is accepted again in another project", async () => {
	// Arrange
	server.use(
		http.post("*/projects/vn/networks\\:import", () =>
			problem(409, "network-exists", "That name is taken."),
		),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);
	const name = dialog.getByRole("textbox", { name: "Name" });
	await userEvent.clear(name);
	await userEvent.type(name, "mine");
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	await waitFor(() =>
		expect(name).toHaveAccessibleDescription(
			"A network of that name is already in this project.",
		),
	);

	// Act
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(await screen.findByRole("option", { name: "gb" }));

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Import network" }),
		).toBeEnabled(),
	);
	expect(name).not.toHaveAccessibleDescription(
		"A network of that name is already in this project.",
	);
});

test("the first-visit Import card opens the dialog", async () => {
	// Arrange
	server.use(listAllNetworks(0), listProjects([]));
	await renderWithRouter({ initialLocation: "/" });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: /^Import a network/ }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New network" }),
	).toBeVisible();
});

test("Replace with a file with the same stem refills Name", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await chooseFile(dialog);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Replace" }));
	await userEvent.upload(fileInput(), ncFile());

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
			"scigrid-de 2",
		),
	);
	expect(dialog.getByRole("button", { name: "Import network" })).toBeEnabled();
});

test("Replace after a refused name names the new file", async () => {
	// Arrange
	server.use(
		http.post("*/projects/:project/networks\\:import", () =>
			problem(409, "network-exists", "That name is taken."),
		),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toBeInvalid(),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Replace" }));
	await userEvent.upload(fileInput(), ncFile("eu-grid.nc"));

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
			"eu-grid",
		),
	);
	expect(dialog.getByRole("button", { name: "Import network" })).toBeEnabled();
});

test("a name edited during the upload keeps its edit, and a refusal by the worker says so", async () => {
	// Arrange
	let answer = () => {};
	const answered = new Promise<void>((resolve) => {
		answer = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async () => {
			await answered;
			return current;
		}),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog, new NodeFile(["netcdf"], "scigrid-de.nc") as File);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Name" }),
		"{Control>}a{/Control}mine",
	);
	answer();
	await screen.findByRole("dialog", { name: /^Importing/ });
	vi.useFakeTimers({ shouldAdvanceTime: true });

	// Act
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "network-exists",
		error: "A network named scigrid-de 2 already exists.",
	});
	await poll();

	// Assert
	const back = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(back.getByRole("textbox", { name: "Name" })).toHaveValue("mine");
	expect(back.getByRole("alert")).toHaveTextContent(
		"A network named scigrid-de 2 already exists.",
	);
});

test("Choose another file after a failure keeps a name the user typed", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { dialog } = await openDialog();
	await chooseFile(dialog);
	await userEvent.type(
		dialog.getByRole("textbox", { name: "Name" }),
		"{Control>}a{/Control}mine",
	);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	current = anImport({
		status: "failed",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		failure_reason: "network-file-unreadable",
		error: "scigrid-de.nc is not a network PyPSA can read.",
	});
	await poll();
	await userEvent.click(
		await screen.findByRole("button", { name: "Choose another file" }),
	);

	// Act
	await userEvent.upload(fileInput(), ncFile("eu-grid.nc"));

	// Assert
	const dialogAgain = within(
		screen.getByRole("dialog", { name: "New network" }),
	);
	await dialogAgain.findByText("eu-grid.nc");
	expect(dialogAgain.getByRole("textbox", { name: "Name" })).toHaveValue(
		"mine",
	);
});

test("Replace with the same stem as a name in error fills Name again", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await chooseFile(dialog, ncFile("run#2.nc"));
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("run#2"),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Replace" }));
	await userEvent.upload(fileInput(), ncFile("run#2.nc"));

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("run#2"),
	);
});

test("Back off a missing page mid-import leaves the import to the background", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { router } = await renderWithRouter({
		initialLocation: "/does-not-exist",
	});
	act(() => useNewNetwork.getState().open("import"));
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await chooseFile(dialog);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	await screen.findByRole("dialog", { name: "Importing scigrid-de 2" });

	// Act
	await act(async () => router.navigate({ to: "/" }));
	current = succeeded();
	await trayPoll();

	// Assert
	expect(await screen.findByText("Imported scigrid-de 2")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull();
});

test("leaving a missing page before the upload is accepted leaves the import to the background", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let accept = () => {};
	const accepted = new Promise<void>((resolve) => {
		accept = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async () => {
			await accepted;
			return current;
		}),
	);
	const { router } = await renderWithRouter({
		initialLocation: "/does-not-exist",
	});
	act(() => useNewNetwork.getState().open("import"));
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await chooseFile(dialog, new NodeFile(["netcdf"], "scigrid-de.nc") as File);
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Act
	await act(async () => router.navigate({ to: "/" }));
	accept();
	await waitFor(() =>
		expect(useImportTray.getState().entries.map((entry) => entry.id)).toContain(
			"imp-1",
		),
	);
	current = succeeded();
	await trayPoll();

	// Assert
	expect(await screen.findByText("Imported scigrid-de 2")).toBeVisible();
});

test("a refusal is filed against the project the upload went to, not the one chosen since", async () => {
	// Arrange
	server.use(
		http.post("*/projects/vn/networks\\:import", async () => {
			await delay(300);
			return problem(409, "network-exists", "That name is taken.");
		}),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog, new NodeFile(["netcdf"], "scigrid-de.nc") as File);
	const name = dialog.getByRole("textbox", { name: "Name" });
	await userEvent.clear(name);
	await userEvent.type(name, "mine");
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Act
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(await screen.findByRole("option", { name: "gb" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"That name is taken.",
	);
	expect(name).not.toHaveAccessibleDescription(
		"A network of that name is already in this project.",
	);
	expect(dialog.getByRole("button", { name: "Import network" })).toBeEnabled();
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(await screen.findByRole("option", { name: "vn" }));
	await waitFor(() =>
		expect(name).toHaveAccessibleDescription(
			"A network of that name is already in this project.",
		),
	);
});

test("a background import that left values out says how many in its toast", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);

	// Act
	current = succeeded(undefined, {
		warnings: keptWarnings(leftOut(2)),
		dropped_warnings: 3,
	});
	await trayPoll();

	// Assert
	expect(
		await screen.findByText("Imported scigrid-de 2, 5 values left out"),
	).toBeVisible();
});

test("a foreground import that left one value out says so in its toast", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	current = succeeded(undefined, {
		warnings: [...leftOut(1), SKIPPED_ROW],
	});
	await poll();

	// Assert
	expect(
		await screen.findByText("Imported scigrid-de 2, 1 value left out"),
	).toBeVisible();
});

const hourly = (count: number) =>
	Array.from(
		{ length: count },
		(_, i) => `2027-01-01T${String(i).padStart(2, "0")}:00:00`,
	);

const importedWithWarnings = () =>
	succeeded(undefined, {
		network: getGetNetworkResponseMock({
			project: "vn",
			name: "scigrid-de 2",
			component_counts: { buses: 585, lines: 852, links: 0 },
			timesteps: hourly(24),
		}),
		warnings: [...leftOut(2), SKIPPED_ROW],
	});

const importedTile = () =>
	screen.findByRole("status", { name: "Imported scigrid-de.nc" });

test("an import opened from the dialog shows the Imported tile with its summary and every warning", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	current = importedWithWarnings();
	await poll();

	// Assert
	const tile = within(await importedTile());
	expect(
		tile.getByText(
			"1,437 components in 2 types · 24 snapshots, 2027-01-01 00:00 to 2027-01-01 23:00",
		),
	).toBeVisible();
	expect(tile.getAllByRole("listitem").map((item) => item.textContent)).toEqual(
		[
			`Generator 'g0' efficiency: ${VALUE_LEFT_OUT.message}`,
			`Generator 'g1' efficiency: ${VALUE_LEFT_OUT.message}`,
			`Carrier: ${SKIPPED_ROW.message}`,
		],
	);
});

test("an import that kept every warning it could says how many it dropped", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	current = succeeded(undefined, {
		warnings: keptWarnings([SKIPPED_ROW]),
		dropped_warnings: 3,
	});
	await poll();

	// Assert
	expect(
		within(await importedTile()).getByText(
			"3 more warnings were not kept; the server log holds them all.",
		),
	).toBeVisible();
});

test("an import opened from the background toast shows the Imported tile", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	current = importedWithWarnings();
	await trayPoll();

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Open" }));

	// Assert
	const tile = within(await importedTile());
	expect(tile.getByText(`Carrier: ${SKIPPED_ROW.message}`)).toBeVisible();
});

test("the Imported tile's title wraps a file name too long for its column", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	current = importedWithWarnings();
	await poll();

	// Assert
	const tile = within(await importedTile());
	expect(tile.getByText("Imported scigrid-de.nc")).toHaveClass("wrap-anywhere");
});

test("an import with no warnings shows only the summary line", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	current = succeeded({ buses: 1, lines: 0, snapshots: 0 });
	await poll();

	// Assert
	const tile = within(await importedTile());
	expect(tile.getByText("1 component in 1 type · no time axis")).toBeVisible();
	expect(tile.queryByRole("list")).toBeNull();
});

test("dismissing the Imported tile clears it from the history entry, so a reload does not bring it back", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { router } = await startImport();
	current = importedWithWarnings();
	await poll();
	await importedTile();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("status", { name: "Imported scigrid-de.nc" }),
		).toBeNull(),
	);
	expect(pathOf(router)).toBe("/projects/vn/networks/scigrid-de 2");
	expect(router.history.location.state.imported).toBeUndefined();
});

test("an Imported tile meant for another network does not show", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { router } = await startImport();
	current = importedWithWarnings();
	await poll();
	await importedTile();

	// Act
	await act(async () =>
		router.navigate({
			to: "/projects/$project/networks/$name",
			params: { project: "vn", name: "scigrid-de" },
			state: (previous) => previous,
		}),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("heading", { level: 1, name: "scigrid-de" }),
		).toBeVisible(),
	);
	expect(router.history.location.state.imported).toBeDefined();
	expect(
		screen.queryByRole("status", { name: "Imported scigrid-de.nc" }),
	).toBeNull();
});

test("the toast's Open is used once, so it cannot bring back a dismissed tile", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	current = importedWithWarnings();
	await trayPoll();
	await userEvent.click(await screen.findByRole("button", { name: "Open" }));
	await importedTile();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Open" })).toBeNull(),
	);
	expect(
		screen.queryByRole("status", { name: "Imported scigrid-de.nc" }),
	).toBeNull();
});

// Each problem's text is the server's own; `src/test/import-messages.ts` says where from.
const refusedContent = (
	problems: NetworkImport["problems"],
	overrides: Partial<NetworkImport> = {},
) =>
	anImport({
		status: "failed",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		failure_reason: "invalid-network-values",
		error: UNSHOWN_ERROR,
		problems,
		...overrides,
	});

test("a failed import lists each place in the file it was refused at", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	const second = { ...REFUSED_LINK_BUS, name: "l1", attribute: "bus1" };
	current = refusedContent([REFUSED_LINK_BUS, second]);
	await poll();

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Could not import scigrid-de 2",
		}),
	);
	const failure = within(dialog.getByRole("alert"));
	expect(
		failure.getByText(`Link 'l0' bus0: ${REFUSED_LINK_BUS.message}`),
	).toBeVisible();
	expect(failure.getByText(`Link 'l1' bus1: ${second.message}`)).toBeVisible();
	// The listing the server writes beside the problems says the same, so the notice
	// shows neither it nor a way to copy it.
	expect(failure.queryByText(UNSHOWN_ERROR)).toBeNull();
	expect(failure.queryByRole("button", { name: "Copy the error" })).toBeNull();
});

test("a problem that names no place in the file shows its message alone", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	current = refusedContent([STRUCTURED_TIMESTEPS]);
	await poll();

	// Assert
	// The toast carries the same notice, so the query names the dialog.
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Could not import scigrid-de 2",
		}),
	);
	expect(dialog.getByText(STRUCTURED_TIMESTEPS.message)).toBeVisible();
});

test("a failed import keeps its warnings in a part that starts closed", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();

	// Act
	current = refusedContent([REFUSED_LINK_BUS], {
		warnings: keptWarnings([SKIPPED_ROW]),
		dropped_warnings: 7,
	});
	await poll();

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Could not import scigrid-de 2",
		}),
	);
	const shown = () => dialog.queryAllByText(`Carrier: ${SKIPPED_ROW.message}`);
	expect(shown()).toHaveLength(0);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "500 warnings" }));

	// Assert
	expect(shown()).toHaveLength(MAX_KEPT_WARNINGS);
	expect(
		dialog.getByText(
			"7 more warnings were not kept; the server log holds them all.",
		),
	).toBeVisible();
});

test("a failed import's text can be copied, and shows no fold of its own", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const written: string[] = [];
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: (text: string) => {
				written.push(text);
				return Promise.resolve();
			},
		},
	});
	await startImport();

	// Act
	current = anImport({
		status: "failed",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		failure_reason: "network-file-unreadable",
		load_failure_reason: "unreadable_content",
		error: UNREADABLE_WORDS,
	});
	await poll();
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Could not import scigrid-de 2",
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Copy the error" }));

	// Assert
	expect(written).toEqual([UNREADABLE_WORDS]);
	expect(await screen.findByText("Copied.")).toBeVisible();
});

test("a failed import's toast names the network, and neither its problems nor its warnings", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);

	// Act
	current = refusedContent([REFUSED_LINK_BUS], { warnings: [SKIPPED_ROW] });
	await poll();

	// Assert
	expect(await screen.findByText("Couldn't import scigrid-de 2")).toBeVisible();
	expect(
		screen.queryByText(`Link 'l0' bus0: ${REFUSED_LINK_BUS.message}`),
	).toBeNull();
	expect(screen.queryByRole("button", { name: "1 warning" })).toBeNull();
	expect(
		await screen.findByRole("button", { name: "Try another file" }),
	).toBeVisible();
});

test("a failed import's toast closes on its own, since the tray keeps its reason", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	current = refusedContent([REFUSED_LINK_BUS]);
	await poll();
	await screen.findByText("Couldn't import scigrid-de 2");

	// Act
	await act(async () => vi.advanceTimersByTimeAsync(30_000));

	// Assert
	await waitFor(() =>
		expect(screen.queryByText("Couldn't import scigrid-de 2")).toBeNull(),
	);
});

test("Show in the Importing toast opens the tray, and Open there goes to the network and keeps the entry", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { router } = await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Show" }));
	const tray = within(await screen.findByRole("dialog", { name: "Activity" }));
	expect(tray.getByText("scigrid-de 2")).toBeVisible();
	current = succeeded();
	await trayPoll();
	await userEvent.click(await tray.findByRole("button", { name: "Open" }));

	// Assert
	await waitFor(() =>
		expect(pathOf(router)).toBe("/projects/vn/networks/scigrid-de 2"),
	);
	expect(useImportTray.getState().entries.map((entry) => entry.name)).toContain(
		"scigrid-de 2",
	);
});

test("Open in the tray forgets what this tab cached under the name, as another tab may have landed the import", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { queryClient } = await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	current = succeeded();
	await trayPoll();
	const stale = ["/projects/vn/networks/scigrid-de 2/versions"];
	queryClient.setQueryData(stale, "old");

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Activity" }),
	);
	const tray = within(await screen.findByRole("dialog", { name: "Activity" }));
	await userEvent.click(tray.getByRole("button", { name: "Open" }));

	// Assert
	await waitFor(() => expect(queryClient.getQueryData(stale)).not.toBe("old"));
});

test("a failure the dialog shows toasts its next action and stays in the tray once the dialog closes", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	current = anImport({
		status: "failed",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		failure_reason: "network-file-unreadable",
		error: "scigrid-de.nc is not a network PyPSA can read.",
	});
	await poll();
	await screen.findByRole("dialog", { name: "Could not import scigrid-de 2" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(
		await screen.findByRole("button", { name: "Activity: 1 failed" }),
	).toBeVisible();
	expect(await screen.findByText("Couldn't import scigrid-de 2")).toBeVisible();
	expect(
		await screen.findByRole("button", { name: "Choose format" }),
	).toBeVisible();
});

test("a taken name the dialog shows does not toast", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	current = anImport({
		status: "failed",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		failure_reason: "network-exists",
		error: "A network called scigrid-de 2 already exists.",
	});

	// Act
	await poll();

	// Assert
	await screen.findByRole("textbox", { name: "Name" });
	expect(screen.queryByText("Couldn't import scigrid-de 2")).toBeNull();
});

test("the dialog warns that it cannot check only after three failed checks in a row", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await startImport();
	server.use(
		http.get("*/imports/:id", () => problem(503, "unavailable", "Try again.")),
	);

	// Act
	await poll();

	// Assert
	await waitFor(() =>
		expect(useImportTray.getState().entries[0]?.failedPolls).toBe(1),
	);
	expect(screen.queryByText("Try again.")).toBeNull();
	await poll();
	await poll();
	expect(await screen.findByText("Try again.")).toBeVisible();
});

test("Open in the tray shows the Imported tile when the import is no longer cached", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const { queryClient } = await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	current = importedWithWarnings();
	await trayPoll();
	queryClient.removeQueries({ queryKey: getGetImportQueryKey("imp-1") });

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Activity" }),
	);
	const tray = within(await screen.findByRole("dialog", { name: "Activity" }));
	await userEvent.click(tray.getByRole("button", { name: "Open" }));

	// Assert
	const tile = within(await importedTile());
	expect(tile.getByText(`Carrier: ${SKIPPED_ROW.message}`)).toBeVisible();
});

test("Choose another file after a retry that reopened with a file starts from the drop zone", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await renderWithRouter({ initialLocation: "/" });
	act(() =>
		useNewNetwork.getState().open("import", "vn", {
			replaces: "imp-0",
			name: "scigrid-de 2",
			file: ncFile(),
		}),
	);
	const opened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(opened.getByText("scigrid-de.nc")).toBeVisible();
	await waitFor(() =>
		expect(
			opened.getByRole("button", { name: "Import network" }),
		).toBeEnabled(),
	);
	await userEvent.click(opened.getByRole("button", { name: "Import network" }));
	await screen.findByRole("dialog", { name: "Importing scigrid-de 2" });
	current = anImport({
		status: "failed",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		failure_reason: "network-file-unreadable",
		error: "scigrid-de.nc is not a network PyPSA can read.",
	});
	await poll();
	const failed = within(
		await screen.findByRole("dialog", {
			name: "Could not import scigrid-de 2",
		}),
	);

	// Act
	await userEvent.click(
		failed.getByRole("button", { name: "Choose another file" }),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New network" }),
	).toHaveTextContent("Drop a network file here");
});

async function chooseFiles(dialog: ReturnType<typeof within>, files: File[]) {
	await userEvent.upload(fileInput(), files);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toBeEnabled(),
	);
}

const rowOf = (dialog: ReturnType<typeof within>, fileName: string) =>
	within(dialog.getByRole("listitem", { name: fileName }));

// Answers each upload with its own import, named as sent, and records the order.
function acceptUploads() {
	const sent: string[] = [];
	let inFlight = 0;
	let mostInFlight = 0;
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			inFlight += 1;
			mostInFlight = Math.max(mostInFlight, inFlight);
			await delay(10);
			inFlight -= 1;
			const name = new URL(request.url).searchParams.get("name") ?? "";
			sent.push(name);
			return anImport({ id: `imp-${name}`, name, file_name: `${name}.nc` });
		}),
	);
	return { sent, mostInFlight: () => mostInFlight };
}

test("two chosen files show the queue without Name or Description, each named for its stem and a taken one suffixed", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await chooseFiles(dialog, [ncFile("scigrid-de.nc"), ncFile("elec.nc")]);

	// Assert
	expect(
		rowOf(dialog, "scigrid-de.nc").getByText("scigrid-de 2"),
	).toBeVisible();
	expect(
		rowOf(dialog, "scigrid-de.nc").getByText("scigrid-de is taken"),
	).toBeVisible();
	expect(rowOf(dialog, "elec.nc").getByText("elec")).toBeVisible();
	expect(dialog.queryByRole("textbox", { name: "Name" })).toBeNull();
	expect(dialog.queryByRole("button", { name: "Add description" })).toBeNull();
	expect(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	).toBeEnabled();
});

test("a file over 4 GiB in the queue is marked and disables Import until it is removed", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		ncFile("a.nc"),
		ncFile("b.nc"),
		ncFile("big.nc", 2 ** 32 + 1),
	]);

	// Assert
	expect(
		rowOf(dialog, "big.nc").getByText(/Over 4 GiB, the most the server takes/),
	).toBeVisible();
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"Remove big.nc to import the other 2 files.",
	);
	expect(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	).toBeDisabled();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Remove big.nc" }));

	// Assert
	expect(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	).toBeEnabled();
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("a file already in the queue is skipped, and removing rows down to one shows the form again", async () => {
	// Arrange
	const { dialog } = await openDialog();
	const a = ncFile("a.nc");
	await chooseFiles(dialog, [a, ncFile("b.nc")]);

	// Act
	await userEvent.upload(fileInput(), [a, ncFile("c.nc")]);

	// Assert
	expect(dialog.getAllByRole("listitem")).toHaveLength(3);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Remove b.nc" }));
	await userEvent.click(dialog.getByRole("button", { name: "Remove c.nc" }));

	// Assert
	expect(await dialog.findByRole("textbox", { name: "Name" })).toHaveValue("a");
	expect(dialog.getByText("a.nc")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Import network" })).toBeEnabled();
});

test("the queue uploads one file at a time, tracks each in the tray, then closes and opens the tray", async () => {
	// Arrange
	const uploads = acceptUploads();
	const { dialog } = await openDialog();
	// A held upload streams its body, which a jsdom File cannot give.
	await chooseFiles(
		dialog,
		["a.nc", "b.nc", "c.nc"].map(
			(name) => new NodeFile(["netcdf"], name) as File,
		),
	);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	expect(uploads.sent).toEqual(["a", "b", "c"]);
	expect(uploads.mostInFlight()).toBe(1);
	expect(useImportTray.getState().entries.map((entry) => entry.name)).toEqual([
		"c",
		"b",
		"a",
	]);
	expect(useImportTray.getState().open).toBe(true);
});

test("a name taken by the time a queued file uploads is sent once more under the next free name", async () => {
	// Arrange
	const held = { vn: ["scigrid-de"] };
	const sent: string[] = [];
	server.use(
		listNetworksOf(held),
		http.post("*/projects/:project/networks\\:import", ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			sent.push(name);
			if (name === "elec") {
				held.vn.push("elec");
				return problem(409, "network-exists", "That name is taken.");
			}
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [ncFile("elec.nc"), ncFile("grid.nc")]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	expect(sent).toEqual(["elec", "elec 2", "grid"]);
});

test("a refused upload stays in the list with its reason while the rest carry on, and Import sends it again", async () => {
	// Arrange
	let refuse = true;
	const sent: string[] = [];
	server.use(
		http.post("*/projects/:project/networks\\:import", ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			sent.push(name);
			if (name === "a" && refuse)
				return problem(
					503,
					"storage-unavailable",
					"The server cannot write to its storage. Try again shortly.",
				);
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [ncFile("a.nc"), ncFile("b.nc"), ncFile("c.nc")]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"2 files are importing in the tray. The server did not take the 1 below. Import sends it again.",
	);
	expect(sent).toEqual(["a", "b", "c"]);
	expect(dialog.getAllByRole("listitem")).toHaveLength(1);
	expect(
		rowOf(dialog, "a.nc").getByText(
			"The server cannot write to its storage. Try again shortly.",
		),
	).toBeVisible();
	expect(dialog.queryByRole("textbox", { name: "Name" })).toBeNull();

	// Act
	refuse = false;
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 1 network" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	expect(sent).toEqual(["a", "b", "c", "a"]);
});

test("Stop lets the file uploading finish and sends no further file", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const sent: string[] = [];
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			sent.push(name);
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	// A held upload streams its body, which a jsdom File cannot give.
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "a.nc") as File,
		new NodeFile(["netcdf"], "b.nc") as File,
		new NodeFile(["netcdf"], "c.nc") as File,
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	expect(
		await dialog.findByRole("button", { name: "Sending 1 of 3" }),
	).toBeDisabled();
	expect(rowOf(dialog, "a.nc").getByText("Uploading")).toBeVisible();
	expect(rowOf(dialog, "b.nc").getByText("Waiting")).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Stop" }));
	release();

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Stopped. 1 file is importing in the tray. The 2 below were not sent.",
	);
	expect(sent).toEqual(["a"]);
	expect(rowOf(dialog, "b.nc").getByText(/Not sent/)).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	).toBeEnabled();
});

test("closing the dialog while the queue sends lets it carry on, shown in the tray with a Stop", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const sent: string[] = [];
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			if (name === "a") await held;
			sent.push(name);
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc", "c.nc"].map(
			(name) => new NodeFile(["netcdf"], name) as File,
		),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 3" });

	// Act
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Activity: 3 running" }),
	);

	// Assert
	const tray = within(await screen.findByRole("dialog", { name: "Activity" }));
	expect(tray.getByText("Uploading 1 of 3")).toBeVisible();
	expect(tray.getByRole("button", { name: "Stop" })).toBeEnabled();

	// Act
	release();

	// Assert
	await waitFor(() => expect(sent).toEqual(["a", "b", "c"]));
	await waitFor(() =>
		expect(useImportTray.getState().entries.map((entry) => entry.name)).toEqual(
			["c", "b", "a"],
		),
	);
	expect(useNewNetwork.getState().isOpen).toBe(false);
});

test("Stop in the tray sends no further file, and the files not sent are listed when the dialog reopens", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const sent: string[] = [];
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			sent.push(name);
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc", "c.nc"].map(
			(name) => new NodeFile(["netcdf"], name) as File,
		),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 3" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "Activity: 3 running" }),
	);
	const tray = within(await screen.findByRole("dialog", { name: "Activity" }));

	// Act
	await userEvent.click(tray.getByRole("button", { name: "Stop" }));
	release();

	// Assert
	await waitFor(() => expect(useImportQueue.getState().sending).toBe(false));
	expect(sent).toEqual(["a"]);

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to create a network" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import a network…" }),
	);

	// Assert
	const reopened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(rowOf(reopened, "b.nc").getByText(/Not sent/)).toBeVisible();
	expect(rowOf(reopened, "c.nc").getByText(/Not sent/)).toBeVisible();
});

test("a file refused while the dialog is closed is reported in a toast", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.post("*/projects/:project/networks\\:import", async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			if (name === "b")
				return problem(
					503,
					"storage-unavailable",
					"The server cannot write to its storage. Try again shortly.",
				);
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc"].map((name) => new NodeFile(["netcdf"], name) as File),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 2" });

	// Act
	await userEvent.keyboard("{Escape}");
	release();

	// Assert
	expect(await screen.findByText("Couldn't import b.nc")).toBeVisible();
	expect(
		screen.getByText(
			"The server cannot write to its storage. Try again shortly.",
		),
	).toBeVisible();
});

test("a dialog reopened before the last upload is accepted stays open when it is", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			if (name === "b") await held;
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc"].map((name) => new NodeFile(["netcdf"], name) as File),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 2 of 2" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	act(() => useNewNetwork.getState().open("blank"));
	await screen.findByRole("dialog", { name: "New network" });

	// Act
	release();

	// Assert
	await waitFor(() => expect(useImportTray.getState().entries).toHaveLength(2));
	expect(useNewNetwork.getState().isOpen).toBe(true);
});

test("Cancel lets go of a list never sent, so a later file opens the form", async () => {
	// Arrange
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [ncFile("a.nc"), ncFile("b.nc")]);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	act(() => {
		useNewNetwork.getState().open("import");
		useNewNetwork.getState().dropFiles([ncFile("c.nc")]);
	});

	// Assert
	const reopened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(await reopened.findByRole("textbox", { name: "Name" })).toHaveValue(
		"c",
	);
	expect(reopened.queryByText("a.nc")).toBeNull();
});

test("several files chosen with one that is not .nc are refused whole", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	fireEvent.change(fileInput(), {
		target: { files: [ncFile("a.nc"), ncFile("notes.txt")] },
	});

	// Assert
	expect(await screen.findByText("Couldn't import 2 files.")).toBeVisible();
	expect(
		screen.getByText("notes.txt isn't a .nc file. Drop only .nc files."),
	).toBeVisible();
	expect(dialog.queryByText("a.nc")).toBeNull();
});

test("Import as during a send lets the list go and opens the retry form once the upload in flight is accepted", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc", "c.nc"].map(
			(name) => new NodeFile(["netcdf"], name) as File,
		),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 3" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);

	// Act
	act(() => {
		useImportQueue.getState().clear();
		useNewNetwork
			.getState()
			.open("import", "vn", { replaces: "imp-old", name: "old" });
	});
	release();

	// Assert
	const reopened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	expect(await reopened.findByRole("textbox", { name: "Name" })).toHaveValue(
		"old",
	);
	expect(reopened.queryByText("b.nc")).toBeNull();
	expect(useNewNetwork.getState().isOpen).toBe(true);
});

test("files added after a Stop do not let Cancel drop the files not sent", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc", "c.nc"].map(
			(name) => new NodeFile(["netcdf"], name) as File,
		),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 3" });
	await userEvent.click(dialog.getByRole("button", { name: "Stop" }));
	release();
	await dialog.findByRole("status");
	await userEvent.upload(fileInput(), [ncFile("d.nc")]);

	// Act
	await userEvent.click(dialog.getByText("Close", { selector: "button" }));

	// Assert
	expect(useImportQueue.getState().rows.map((row) => row.file.name)).toEqual([
		"b.nc",
		"c.nc",
		"d.nc",
	]);
});

test("a file named only .nc gets a name in the list", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	await chooseFiles(dialog, [ncFile(".nc"), ncFile("b.nc")]);

	// Assert
	// The file name, and the network name it becomes.
	expect(rowOf(dialog, ".nc").getAllByText(".nc")).toHaveLength(2);
});

test("removing the refused rows from a list takes its summary with them", async () => {
	// Arrange
	server.use(
		http.post("*/projects/:project/networks\\:import", ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			if (name === "a")
				return problem(503, "storage-unavailable", "The storage is down.");
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [ncFile("a.nc"), ncFile("b.nc")]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("alert");
	await userEvent.upload(fileInput(), [ncFile("c.nc"), ncFile("d.nc")]);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Remove a.nc" }));

	// Assert
	expect(dialog.queryByRole("alert")).toBeNull();
	expect(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();
});

test("files chosen while a send still runs are refused with a toast", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc"].map((name) => new NodeFile(["netcdf"], name) as File),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 2" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	act(() => {
		useImportQueue.getState().clear();
		useNewNetwork
			.getState()
			.open("import", "vn", { replaces: "imp-old", name: "old" });
	});
	await screen.findByRole("dialog", { name: "New network" });

	// Act
	await userEvent.upload(fileInput(), [ncFile("c.nc"), ncFile("d.nc")]);

	// Assert
	expect(
		await screen.findByText("A network is already being created."),
	).toBeVisible();
	release();
});

test("a list kept across a close goes back to its project, and counts the names it sent as taken", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const sent: string[] = [];
	server.use(
		http.post(
			"*/projects/:project/networks\\:import",
			async ({ request, params }) => {
				const name = new URL(request.url).searchParams.get("name") ?? "";
				await held;
				sent.push(`${String(params.project)}/${name}`);
				return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
					status: 202,
				});
			},
		),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "a.nc") as File,
		new NodeFile(["netcdf, larger"], "a.nc") as File,
		new NodeFile(["netcdf"], "b.nc") as File,
	]);
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(await screen.findByRole("option", { name: "gb" }));
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 3" });
	await userEvent.click(dialog.getByRole("button", { name: "Stop" }));
	await userEvent.keyboard("{Escape}");
	release();
	await waitFor(() => expect(sent).toEqual(["gb/a"]));
	await waitFor(() => expect(useImportQueue.getState().sending).toBe(false));

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to create a network" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import a network…" }),
	);
	const reopened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			reopened.getByRole("combobox", { name: "Project" }),
		).toHaveTextContent("gb"),
	);
	expect(rowOf(reopened, "a.nc").getByText("a 2")).toBeVisible();

	// Act
	await userEvent.click(
		reopened.getByRole("button", { name: "Import 2 networks" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	expect(sent).toEqual(["gb/a", "gb/a 2", "gb/b"]);
});

test("a Stop during a 409 retry still sends the file under the next free name, and Stop says it is stopping", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const sent: string[] = [];
	server.use(
		http.post("*/projects/:project/networks\\:import", async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			sent.push(name);
			if (name === "a")
				return problem(409, "network-exists", "That name is taken.");
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "a.nc") as File,
		new NodeFile(["netcdf"], "b.nc") as File,
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 2" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Stop" }));

	// Assert
	expect(
		dialog.getByRole("button", { name: "Stopping after this file" }),
	).toBeDisabled();

	// Act
	release();

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Stopped. 1 file is importing in the tray. The 1 below was not sent.",
	);
	expect(sent).toEqual(["a", "a 2"]);
	expect(dialog.queryByRole("alert")).toBeNull();
});

test("a Stop after a refusal names both the files not sent and the refused one", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.post("*/projects/:project/networks\\:import", async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			if (name === "a")
				return problem(
					503,
					"storage-unavailable",
					"The server cannot write to its storage. Try again shortly.",
				);
			await held;
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc", "c.nc"].map(
			(name) => new NodeFile(["netcdf"], name) as File,
		),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 2 of 3" });

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Stop" }));
	release();

	// Assert
	expect(await dialog.findByRole("status")).toHaveTextContent(
		"Stopped. 1 file is importing in the tray. The 1 below was not sent.",
	);
	expect(dialog.getByRole("alert")).toHaveTextContent(
		"The server did not take the 1 below. Import sends it again.",
	);
	expect(dialog.getByRole("alert")).not.toHaveTextContent("importing");
});

test("a file in flight when Import as lets the list go is toasted if it is refused", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.post("*/projects/:project/networks\\:import", async () => {
			await held;
			return problem(
				503,
				"storage-unavailable",
				"The server cannot write to its storage. Try again shortly.",
			);
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc"].map((name) => new NodeFile(["netcdf"], name) as File),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 2" });
	await userEvent.keyboard("{Escape}");

	// Act
	act(() => {
		useImportQueue.getState().clear();
		useNewNetwork
			.getState()
			.open("import", "vn", { replaces: "imp-old", name: "old" });
	});
	release();

	// Assert
	expect(await screen.findByText("Couldn't import a.nc")).toBeVisible();
	expect(
		screen.getByText(
			"The server cannot write to its storage. Try again shortly.",
		),
	).toBeVisible();
});

test("a file whose stem ends in a space is sent under the trimmed stem", async () => {
	// Arrange
	const { sent } = acceptUploads();
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "grid .nc") as File,
		new NodeFile(["netcdf"], "b.nc") as File,
	]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);

	// Assert
	await waitFor(() => expect(sent).toEqual(["grid", "b"]));
});

test("a 409 retry in a resumed list skips the names its earlier send took", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const sent: string[] = [];
	server.use(
		http.post("*/projects/:project/networks\\:import", async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			// A name sent earlier is still importing, so the listing does not hold it yet.
			const taken = name === "b" || sent.includes(name);
			sent.push(name);
			if (taken) return problem(409, "network-exists", "That name is taken.");
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "b 2.nc") as File,
		new NodeFile(["netcdf"], "c.nc") as File,
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 2" });
	await userEvent.click(dialog.getByRole("button", { name: "Stop" }));
	release();
	await dialog.findByRole("status");
	await userEvent.upload(fileInput(), [
		new NodeFile(["netcdf"], "b.nc") as File,
	]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);

	// Assert
	await waitFor(() => expect(sent).toEqual(["b 2", "c", "b", "b 3"]));
});

test("a kept list's project gives way to the project the dialog opens on", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "a.nc") as File,
		new NodeFile(["netcdf"], "b.nc") as File,
	]);
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(await screen.findByRole("option", { name: "gb" }));
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 2" });
	await userEvent.click(dialog.getByRole("button", { name: "Stop" }));
	await userEvent.keyboard("{Escape}");
	release();
	await waitFor(() => expect(useImportQueue.getState().sending).toBe(false));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);

	// Act
	act(() => useNewNetwork.getState().open("import", "vn"));

	// Assert
	const reopened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await waitFor(() =>
		expect(
			reopened.getByRole("combobox", { name: "Project" }),
		).toHaveTextContent("vn"),
	);
	expect(rowOf(reopened, "b.nc").getByText(/Not sent/)).toBeVisible();
});

test("a queue reopened mid-send closes the dialog when every file is accepted", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "a.nc") as File,
		new NodeFile(["netcdf"], "b.nc") as File,
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 2" });
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to create a network" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import a network…" }),
	);
	const reopened = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await reopened.findByRole("button", { name: "Sending 1 of 2" });

	// Act
	release();

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull(),
	);
	expect(useImportTray.getState().entries).toHaveLength(2);
});

test("a retry that lets a sending list go names the files it never sent", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "a.nc") as File,
		new NodeFile(["netcdf"], "b.nc") as File,
		new NodeFile(["netcdf"], "c.nc") as File,
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 3" });
	await userEvent.keyboard("{Escape}");

	// Act
	act(() => useImportQueue.getState().clear());
	release();

	// Assert
	expect(await screen.findByText("2 files were not sent.")).toBeVisible();
	expect(screen.getByText("b.nc, c.nc")).toBeVisible();
});

test("a retry that lets a stopped list go names the files it never sent", async () => {
	// Arrange
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			await held;
			return anImport({ id: `imp-${name}`, name });
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [
		new NodeFile(["netcdf"], "a.nc") as File,
		new NodeFile(["netcdf"], "b.nc") as File,
	]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);
	await dialog.findByRole("button", { name: "Sending 1 of 2" });
	await userEvent.click(dialog.getByRole("button", { name: "Stop" }));
	release();
	await dialog.findByRole("status");

	// Act
	act(() => useImportQueue.getState().clear());

	// Assert
	expect(await screen.findByText("1 file was not sent.")).toBeVisible();
	expect(screen.getByText("b.nc")).toBeVisible();
});

test("an import the dialog shows to its end sends network_imported once", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	await startImport();

	// Act
	current = succeeded();
	await poll();
	await trayPoll();

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("network_imported", {
			framework: "pypsa",
			outcome: "succeeded",
		}),
	);
	await trayPoll();
	expect(track).toHaveBeenCalledTimes(1);
});

test("an import that fails in the background sends network_imported with its reason", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);

	// Act
	current = anImport({
		status: "failed",
		started_at: new Date().toISOString(),
		finished_at: new Date().toISOString(),
		failure_reason: "network-file-unreadable",
	});
	await trayPoll();

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("network_imported", {
			framework: "pypsa",
			outcome: "failed",
			reason: "network-file-unreadable",
		}),
	);
	expect(track).toHaveBeenCalledTimes(1);
});

test("a cancelled import sends network_imported as cancelled", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	server.use(
		getCancelImportMockHandler(() => {
			current = anImport({
				status: "cancelled",
				finished_at: new Date().toISOString(),
			});
			return current;
		}),
	);
	current = anImport({ status: "running", phase: "reading" });
	await startImport();

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Cancel import" }));

	// Assert
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("network_imported", {
			framework: "pypsa",
			outcome: "cancelled",
		}),
	);
	expect(track).toHaveBeenCalledTimes(1);
});

test("a name taken while the import waited sends no network_imported", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	await startImport();

	// Act
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "network-exists",
	});
	await poll();

	// Assert
	await screen.findByRole("textbox", { name: "Name" });
	expect(track).not.toHaveBeenCalled();
});

test("an end another tab stored as reported is not sent again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	const [entry] = readStoredImports();
	localStorage.setItem(
		"conductor.imports",
		JSON.stringify([
			{
				...entry,
				status: "failed",
				finished_at: new Date().toISOString(),
				reported: true,
			},
		]),
	);
	expect(readStoredImports()).toHaveLength(1);

	// Act
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "network-file-unreadable",
	});
	await trayPoll();

	// Assert
	await screen.findByText("Couldn't import scigrid-de 2");
	expect(track).not.toHaveBeenCalled();
});

test("a file the server refuses in a queue sends network_imported as failed with the problem's slug", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects/:project/networks\\:import", ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			if (name === "a")
				return problem(503, "storage-unavailable", "Storage is down.");
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [ncFile("a.nc"), ncFile("b.nc")]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);

	// Assert
	await dialog.findByRole("alert");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "failed",
		reason: "storage-unavailable",
	});
});

const upload503 = () =>
	http.post("*/projects/:project/networks\\:import", () =>
		problem(503, "storage-unavailable", "Storage is down."),
	);

test("a refusal whose problem type is not a string is sent as refused, and the queue carries on", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects/:project/networks\\:import", ({ request }) => {
			const name = new URL(request.url).searchParams.get("name") ?? "";
			if (name === "a")
				return HttpResponse.json(
					{ type: 42, status: 503, detail: "Storage is down." },
					{
						status: 503,
						headers: { "content-type": "application/problem+json" },
					},
				);
			return HttpResponse.json(anImport({ id: `imp-${name}`, name }), {
				status: 202,
			});
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [ncFile("a.nc"), ncFile("b.nc")]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);

	// Assert
	await dialog.findByRole("alert");
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "failed",
		reason: "refused",
	});
	expect(useImportTray.getState().entries.map((e) => e.name)).toEqual(["b"]);
});

test("a refusal whose problem type is not under /problems/ is sent as refused", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects/:project/networks\\:import", () =>
			HttpResponse.json(
				{ type: "/errors/storage-unavailable", status: 503 },
				{
					status: 503,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [ncFile("a.nc"), ncFile("b.nc")]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);

	// Assert
	await dialog.findByRole("alert");
	expect(track.mock.calls.map(([, p]) => p.reason)).toEqual([
		"refused",
		"refused",
	]);
});

test("a queued file refused twice as a taken name sends no network_imported", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects/:project/networks\\:import", () =>
			problem(409, "network-exists", "That name is taken."),
		),
	);
	const { dialog } = await openDialog();
	await chooseFiles(dialog, [ncFile("a.nc"), ncFile("b.nc")]);

	// Act
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 2 networks" }),
	);

	// Assert
	await dialog.findByRole("alert");
	expect(track).not.toHaveBeenCalled();
});

test("an upload the single-file form is refused sends network_imported as failed with the problem's slug", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(upload503());
	const { dialog } = await openDialog();
	await chooseFile(dialog);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	await dialog.findByRole("alert");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "failed",
		reason: "storage-unavailable",
	});
});

test("a 409 the single-file form shows as a taken name sends no network_imported", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects/:project/networks\\:import", () =>
			problem(409, "network-exists", "That name is taken."),
		),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toBeInvalid(),
	);
	expect(track).not.toHaveBeenCalled();
});

test("a 409 with another problem sends network_imported as failed", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects/:project/networks\\:import", () =>
			problem(409, "name-conflict", "That name is taken."),
		),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "failed",
		reason: "name-conflict",
	});
});

test("an import accepted already failed is reported once", async () => {
	// Arrange
	const track = startUserpilot();
	current = anImport({
		status: "failed",
		finished_at: new Date().toISOString(),
		failure_reason: "dispatch-error",
	});
	const { dialog } = await openDialog();
	await chooseFile(dialog);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "failed",
		reason: "dispatch-error",
	});
});

test("a finished entry starts no tracker after a reload", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	current = succeeded();
	await trayPoll();
	await waitFor(() => expect(track).toHaveBeenCalledTimes(1));
	cleanup();

	// Act
	useImportTray.setState({ entries: readStoredImports() });
	await renderWithRouter({ initialLocation: "/" });
	await trayPoll();

	// Assert
	expect(track).toHaveBeenCalledTimes(1);
});

test("an import still running at a reload is sent once when it ends", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	cleanup();
	useImportTray.setState({ entries: readStoredImports() });
	await renderWithRouter({ initialLocation: "/" });

	// Act
	current = succeeded();
	await trayPoll();
	await trayPoll();

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalled());
	await trayPoll();
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "succeeded",
	});
});

test("an import forgotten before its end arrives sends nothing", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	await startImport();
	await userEvent.click(
		screen.getByRole("button", { name: "Continue in background" }),
	);
	server.use(
		http.get("*/imports/:id", () =>
			problem(404, "import-not-found", "No such import."),
		),
	);
	await trayPoll();
	await waitFor(() => expect(useImportTray.getState().entries).toEqual([]));

	// Act
	server.use(http.get("*/imports/:id", () => HttpResponse.json(succeeded())));
	await trayPoll();
	await trayPoll();

	// Assert
	expect(track).not.toHaveBeenCalled();
});

test("a refusal whose slug is longer than a token is sent as refused", async () => {
	// Arrange
	const track = startUserpilot();
	server.use(
		http.post("*/projects/:project/networks\\:import", () =>
			problem(503, "a".repeat(70), "Storage is down."),
		),
	);
	const { dialog } = await openDialog();
	await chooseFile(dialog);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));

	// Assert
	await dialog.findByRole("alert");
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "failed",
		reason: "refused",
	});
});

test("several imports that end each send their own network_imported, and none when they are accepted", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const track = startUserpilot();
	let ended = false;
	acceptUploads();
	server.use(
		http.get("*/imports/:id", ({ params }) => {
			const id = String(params.id);
			const name = id.replace("imp-", "");
			if (!ended) return HttpResponse.json(anImport({ id, name }));
			const finished = new Date().toISOString();
			if (name === "b")
				return HttpResponse.json(
					anImport({
						id,
						name,
						status: "failed",
						finished_at: finished,
						failure_reason: "network-file-unreadable",
					}),
				);
			if (name === "c")
				return HttpResponse.json(
					anImport({ id, name, status: "cancelled", finished_at: finished }),
				);
			return HttpResponse.json(succeeded(undefined, { id, name }));
		}),
	);
	const { dialog } = await openDialog();
	await chooseFiles(
		dialog,
		["a.nc", "b.nc", "c.nc"].map(
			(name) => new NodeFile(["netcdf"], name) as File,
		),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 3 networks" }),
	);
	await waitFor(() => expect(useImportTray.getState().entries).toHaveLength(3));
	expect(track).not.toHaveBeenCalled();

	// Act
	ended = true;
	await trayPoll();

	// Assert
	await waitFor(() => expect(track).toHaveBeenCalledTimes(3));
	await trayPoll();
	expect(track.mock.calls).toHaveLength(3);
	expect(track.mock.calls).toEqual(
		expect.arrayContaining([
			["network_imported", { framework: "pypsa", outcome: "succeeded" }],
			[
				"network_imported",
				{
					framework: "pypsa",
					outcome: "failed",
					reason: "network-file-unreadable",
				},
			],
			["network_imported", { framework: "pypsa", outcome: "cancelled" }],
		]),
	);
});
