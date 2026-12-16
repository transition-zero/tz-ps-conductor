import { File as NodeFile } from "node:buffer";
import { getGetCapabilitiesQueryKey } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import {
	getGetImportMockHandler,
	getGetImportResponseMock,
	getImportNetworkMockHandler,
} from "@tz-ps-conductor/sdk/generated/imports/imports.msw";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import {
	getGetNetworkMockHandler,
	getGetNetworkResponseMock,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import { useNewProject } from "@/features/projects/use-new-project";
import { overviewReads } from "@/test/overview-reads";
import {
	act,
	createEvent,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

const empty = { items: [], total: 0, limit: 0, offset: 0 };

const capabilities = (networkFiles: {
	is_available: boolean;
	detail: string;
}) =>
	getGetCapabilitiesMockHandler({
		network_history: { is_available: true, reason: "configured", detail: "" },
		run_measures: { is_available: true, reason: "configured", detail: "" },
		workflow_runs: { is_available: true, reason: "configured", detail: "" },
		mcp_server: {
			is_available: false,
			reason: "configured",
			detail: "",
			allows_deletes: false,
		},
		network_files: {
			...networkFiles,
			reason: "configured",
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

let current: NetworkImport;

beforeEach(() => {
	overviewReads();
	current = getGetImportResponseMock({
		id: "imp-1",
		project: "vn",
		name: "scigrid-de",
		status: "running",
		phase: "reading",
		started_at: new Date().toISOString(),
		finished_at: null,
		error: null,
		failure_reason: null,
		network: null,
		warnings: [],
		dropped_warnings: 0,
	});
	server.use(
		capabilities({ is_available: true, detail: "" }),
		getListProjectsMockHandler({
			...empty,
			items: ["vn", "gb"].map((name) =>
				getGetProjectResponseMock({ name, network_count: 0 }),
			),
			total: 2,
		}),
		getGetProjectMockHandler(({ params }) =>
			getGetProjectResponseMock({
				name: String(params.project),
				network_count: 0,
			}),
		),
		getListNetworksMockHandler(empty),
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
		getGetNetworkMockHandler(({ params }) =>
			getGetNetworkResponseMock({
				project: String(params.project),
				name: String(params.name),
			}),
		),
		getImportNetworkMockHandler(() => current),
		getGetImportMockHandler(() => current),
	);
});

const nc = (name: string) => new File(["netcdf"], name);

function transfer(files: File[], folder = false) {
	return {
		types: ["Files"],
		files,
		items: files.map((file) => ({
			webkitGetAsEntry: () => ({ isDirectory: folder, name: file.name }),
		})),
	};
}

const dragFiles = () =>
	fireEvent.dragEnter(document.body, { dataTransfer: transfer([]) });

function dropFiles(files: File[], folder = false) {
	const drop = createEvent.drop(document.body, {
		dataTransfer: transfer(files, folder),
	});
	fireEvent(document.body, drop);
	return drop;
}

const overlay = (title = "Drop to import networks") =>
	screen.getByText(title).parentElement;

async function newNetwork() {
	const dialog = within(
		await screen.findByRole("dialog", { name: "New network" }),
	);
	await waitFor(() =>
		expect(dialog.getByRole("combobox", { name: "Project" })).toBeEnabled(),
	);
	return dialog;
}

async function importReady() {
	const dialog = await newNetwork();
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Import network" }),
		).toBeEnabled(),
	);
	return dialog;
}

async function openOn(initialLocation: string, heading: string) {
	const rendered = await renderWithRouter({ initialLocation });
	await screen.findByRole("heading", { name: heading });
	return rendered;
}

test("dragging files over a project page shows the overlay naming the project, and another drag shows none", async () => {
	// Arrange
	await openOn("/projects/vn", "vn");

	// Act
	fireEvent.dragEnter(document.body, {
		dataTransfer: { types: ["text/plain"] },
	});

	// Assert
	expect(screen.queryByText("Drop to import networks")).toBeNull();

	// Act
	dragFiles();

	// Assert
	expect(overlay()).toHaveTextContent(
		"Each file becomes a new network in vnPyPSA netCDF (.nc) files",
	);

	// Act
	fireEvent.dragLeave(document.body, { dataTransfer: transfer([]) });

	// Assert
	expect(screen.queryByText("Drop to import networks")).toBeNull();
});

test("dragging files over Home says the name and project come next", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "New network" });

	// Act
	dragFiles();

	// Assert
	expect(overlay()).toHaveTextContent("You choose the project next");
});

test("a .nc dropped on a project page opens New network on Import file with the file, its stem and the project", async () => {
	// Arrange
	await openOn("/projects/gb", "gb");
	dragFiles();

	// Act
	const drop = dropFiles([nc("elec_s_256.nc")]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(screen.queryByText("Drop to import networks")).toBeNull();
	const dialog = await newNetwork();
	expect(dialog.getByRole("tab", { name: "Import file" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(dialog.getByText("elec_s_256.nc")).toBeVisible();
	// The name waits on the project's networks, which the dialog reads itself.
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(
			"elec_s_256",
		),
	);
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"gb",
	);
});

test("a .nc dropped on a network's page chooses that network's project", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: "/projects/gb/networks/grid" });
	await screen.findByRole("heading", { name: "grid" });

	// Act
	dropFiles([nc("elec.nc")]);

	// Assert
	const dialog = await newNetwork();
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"gb",
	);
});

test("over the open New network dialog a drop switches to Import file, replaces the file and keeps the project chosen", async () => {
	// Arrange
	await openOn("/projects/vn", "vn");
	await userEvent.click(screen.getByRole("button", { name: "New network" }));
	const dialog = await newNetwork();
	await userEvent.click(dialog.getByRole("combobox", { name: "Project" }));
	await userEvent.click(await screen.findByRole("option", { name: "gb" }));

	// Act
	dragFiles();

	// Assert
	expect(overlay()).toHaveTextContent(
		"Files open in the Import file tab, keeping the project you chose",
	);

	// Act
	dropFiles([nc("first.nc")]);

	// Assert
	expect(
		await dialog.findByRole("tab", { name: "Import file", selected: true }),
	).toBeVisible();
	expect(await dialog.findByText("first.nc")).toBeVisible();
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("first"),
	);
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"gb",
	);

	// Act
	dropFiles([nc("second.nc")]);

	// Assert
	expect(await dialog.findByText("second.nc")).toBeVisible();
	expect(dialog.queryByText("first.nc")).toBeNull();
	await waitFor(() =>
		expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("second"),
	);

	// Act
	await userEvent.clear(dialog.getByRole("textbox", { name: "Name" }));
	await userEvent.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");
	dropFiles([nc("third.nc")]);

	// Assert
	expect(await dialog.findByText("third.nc")).toBeVisible();
	expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Mine");
});

test("a drop while the dialog's import uploads or runs is refused with a toast", async () => {
	// Arrange
	let upload = () => {};
	const uploaded = new Promise<void>((resolve) => {
		upload = resolve;
	});
	server.use(
		getImportNetworkMockHandler(async () => {
			await uploaded;
			return current;
		}),
	);
	await openOn("/projects/vn", "vn");
	// A held upload streams its body, which a jsdom File cannot give.
	dropFiles([new NodeFile(["netcdf"], "scigrid-de.nc") as File]);
	const dialog = await importReady();
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Import network" }),
		).toBeDisabled(),
	);

	// Act
	dropFiles([nc("other.nc")]);

	// Assert
	expect(
		await screen.findByText("A network is already being created."),
	).toBeVisible();

	// Act
	upload();
	await screen.findByRole("dialog", { name: "Importing scigrid-de" });
	dropFiles([nc("later.nc")]);

	// Assert
	await waitFor(() =>
		expect(
			screen.getAllByText("A network is already being created."),
		).toHaveLength(2),
	);
	expect(
		screen.getByRole("dialog", { name: "Importing scigrid-de" }),
	).toBeVisible();
});

test("an import running in the background does not block a drop", async () => {
	// Arrange
	await openOn("/projects/vn", "vn");
	dropFiles([nc("scigrid-de.nc")]);
	const dialog = await importReady();
	await userEvent.click(dialog.getByRole("button", { name: "Import network" }));
	const progress = within(
		await screen.findByRole("dialog", { name: "Importing scigrid-de" }),
	);
	await userEvent.click(
		progress.getByRole("button", { name: "Continue in background" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("button", { name: "Continue in background" }),
		).toBeNull(),
	);

	// Act
	dropFiles([nc("next.nc")]);

	// Assert
	const reopened = await newNetwork();
	expect(reopened.getByText("next.nc")).toBeVisible();
});

test("with another dialog open there is no overlay, and a drop does nothing though the window does not follow it", async () => {
	// Arrange
	await openOn("/projects/vn", "vn");
	act(() => useNewProject.setState({ open: true }));
	await screen.findByRole("dialog", { name: "New project" });

	// Act
	dragFiles();
	const drop = dropFiles([nc("grid.nc")]);

	// Assert
	expect(screen.queryByText("Drop to import networks")).toBeNull();
	expect(drop.defaultPrevented).toBe(true);
	expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull();
});

test("several .nc files dropped on a project page open the queue with each file, in that project", async () => {
	// Arrange
	await openOn("/projects/gb", "gb");

	// Act
	dropFiles([nc("a.nc"), nc("b.nc"), nc("c.nc")]);

	// Assert
	const dialog = await newNetwork();
	expect(dialog.getByText("a.nc")).toBeVisible();
	expect(dialog.getByText("b.nc")).toBeVisible();
	expect(dialog.getByText("c.nc")).toBeVisible();
	expect(dialog.getByRole("combobox", { name: "Project" })).toHaveTextContent(
		"gb",
	);
	expect(
		await dialog.findByRole("button", { name: "Import 3 networks" }),
	).toBeVisible();
});

test("a drop on the open dialog's list adds its files", async () => {
	// Arrange
	await openOn("/projects/vn", "vn");
	dropFiles([nc("a.nc"), nc("b.nc")]);
	const dialog = await newNetwork();
	await dialog.findByRole("button", { name: "Import 2 networks" });

	// Act
	dropFiles([nc("c.nc")]);

	// Assert
	expect(
		await dialog.findByRole("button", { name: "Import 3 networks" }),
	).toBeVisible();
	expect(dialog.getByText("a.nc")).toBeVisible();
	expect(dialog.getByText("c.nc")).toBeVisible();
});

test("a file of another kind, a mix holding one, or a folder are refused with a toast", async () => {
	// Arrange
	await openOn("/projects/vn", "vn");

	// Act
	dropFiles([new File(["x"], "notes.txt")]);
	dropFiles([nc("a.nc"), nc("b.nc"), new File(["x"], "summary.csv")]);
	dropFiles([new File([""], "pypsa-eur-runs")], true);

	// Assert
	expect(await screen.findByText("Couldn't import notes.txt.")).toBeVisible();
	expect(screen.getByText("It isn't a .nc file.")).toBeVisible();
	expect(screen.getByText("Couldn't import 3 files.")).toBeVisible();
	expect(
		screen.getByText("summary.csv isn't a .nc file. Drop only .nc files."),
	).toBeVisible();
	expect(screen.getByText("Couldn't import pypsa-eur-runs.")).toBeVisible();
	expect(
		screen.getByText(
			"Folders can't be imported. Open it and drop the .nc files inside.",
		),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull();
});
test("a drag while the server's capabilities load shows no overlay", async () => {
	// Arrange
	server.use(
		http.get("*/capabilities", async () => {
			await delay("infinite");
		}),
	);
	await openOn("/projects/vn", "vn");

	// Act
	dragFiles();

	// Assert
	expect(screen.queryByText("Drop to import networks")).toBeNull();
});

test("where the server cannot read network files there is no overlay, and a drop says why", async () => {
	// Arrange
	server.use(
		capabilities({
			is_available: false,
			detail: "Set NETWORK_FILES to import network files.",
		}),
	);
	const { queryClient } = await openOn("/projects/vn", "vn");
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getGetCapabilitiesQueryKey()),
		).toBeDefined(),
	);

	// Act
	dragFiles();

	// Assert
	expect(screen.queryByText("Drop to import networks")).toBeNull();

	// Act
	const drop = dropFiles([nc("grid.nc")]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(
		await screen.findByText("Set NETWORK_FILES to import network files."),
	).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull();
});

test.each([
	["failed", "Could not import scigrid-de"],
	["cancelled", "Import cancelled"],
] as const)(
	"a drop after a %s import starts the Import form again with the file and its stem",
	async (status, heading) => {
		// Arrange
		current = { ...current, status, finished_at: new Date().toISOString() };
		await openOn("/projects/vn", "vn");
		dropFiles([nc("scigrid-de.nc")]);
		const dialog = await importReady();
		await userEvent.click(
			dialog.getByRole("button", { name: "Import network" }),
		);
		await screen.findByRole("dialog", { name: heading });

		// Act
		dropFiles([nc("next.nc")]);

		// Assert
		const reopened = await newNetwork();
		expect(reopened.getByText("next.nc")).toBeVisible();
		expect(reopened.getByRole("textbox", { name: "Name" })).toHaveValue("next");
		expect(reopened.getByRole("tab", { name: "Import file" })).toBeVisible();
	},
);

test("with the command palette open there is no overlay, and a drop does nothing", async () => {
	// Arrange
	await openOn("/projects/vn", "vn");
	await userEvent.click(screen.getByRole("button", { name: "Search" }));
	await screen.findByRole("dialog", { name: "Command palette" });

	// Act
	dragFiles();
	const drop = dropFiles([nc("grid.nc")]);

	// Assert
	expect(screen.queryByText("Drop to import networks")).toBeNull();
	expect(drop.defaultPrevented).toBe(true);
	expect(screen.queryByRole("dialog", { name: "New network" })).toBeNull();
});

test("where the server cannot read network files, a file of another kind says why too", async () => {
	// Arrange
	server.use(
		capabilities({
			is_available: false,
			detail: "Set NETWORK_FILES to import network files.",
		}),
	);
	const { queryClient } = await renderWithRouter({ initialLocation: "/" });
	await screen.findByRole("button", { name: "New network" });
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getGetCapabilitiesQueryKey()),
		).toBeDefined(),
	);

	// Act
	dropFiles([new File(["x"], "notes.txt")]);

	// Assert
	expect(
		await screen.findByText("Set NETWORK_FILES to import network files."),
	).toBeVisible();
	expect(screen.queryByText("It isn't a .nc file.")).toBeNull();
});
