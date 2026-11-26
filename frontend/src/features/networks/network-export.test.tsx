import { getGetCapabilitiesQueryKey } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
import type { NetworkExport } from "@tz-ps-conductor/sdk/generated/model/networkExport";
import { delay, HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
import { tree } from "#/test/explorer";
import {
	capabilitiesWithFormats,
	fileFormat,
	network,
	networkExport,
} from "#/test/fixtures";
import { serveIberiaWithBase } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	within,
} from "#/test/render";
import { server } from "#/test/server";

const downloads = captureDownloads();

const NETWORK_PAGE = "/projects/Iberia%202035/networks/iberia-base";

const QUEUED = networkExport("e-1");
const RUNNING = networkExport("e-1", { status: "running" });
const SUCCEEDED = networkExport("e-1", {
	status: "succeeded",
	has_file: true,
});
const FILE_GONE = networkExport("e-1", { status: "succeeded" });
const CANCELLED = networkExport("e-1", { status: "cancelled" });

afterEach(() => {
	vi.useRealTimers();
});

function pollEveryTick() {
	vi.useFakeTimers({ shouldAdvanceTime: true });
}

async function tick(ms = 2_000) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

// Answers the submit with `accepted`, then each read of the export with the
// statuses in turn, the last for every later read.
function arrangeExport(
	accepted: NetworkExport,
	...reads: NetworkExport[]
): URL[] {
	const sent: URL[] = [];
	let read = 0;
	server.use(
		http.post("*/projects/:project/networks/:action", ({ request }) => {
			sent.push(new URL(request.url));
			return HttpResponse.json(accepted, { status: 202 });
		}),
		http.get("*/exports/:id", () => {
			const body = reads[Math.min(read, reads.length - 1)];
			read += 1;
			return HttpResponse.json(body);
		}),
	);
	return sent;
}

function serveFormats(...formats: ReturnType<typeof fileFormat>[]) {
	server.use(getGetCapabilitiesMockHandler(capabilitiesWithFormats(formats)));
}

async function openNetworkActions() {
	await userEvent.click(
		await screen.findByRole("button", { name: "Network actions" }),
	);
	return screen.findByRole("menu");
}

async function exportAsPyPSA() {
	const menu = await openNetworkActions();
	await userEvent.click(
		await within(menu).findByRole("menuitem", {
			name: "Export as PyPSA NetCDF (.nc)",
		}),
	);
}

test("a PyPSA network offers an export for each format of its framework that can export", async () => {
	// Arrange
	serveIberiaWithBase();
	serveFormats(
		fileFormat("pypsa-netcdf", { can_export: true }),
		fileFormat("pypsa-hdf5", {
			title: "PyPSA HDF5",
			file_extension: ".h5",
			can_export: false,
		}),
		fileFormat("calliope-netcdf", {
			framework: "Calliope",
			title: "Calliope NetCDF",
			can_export: true,
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Act
	const menu = await openNetworkActions();

	// Assert
	expect(
		await within(menu).findByRole("menuitem", {
			name: "Export as PyPSA NetCDF (.nc)",
		}),
	).toBeInTheDocument();
	expect(
		within(menu)
			.getAllByRole("menuitem")
			.map((item) => item.textContent)
			.filter((label) => label?.startsWith("Export as")),
	).toEqual(["Export as PyPSA NetCDF (.nc)"]);
});

test("a network whose framework has no format that can export shows no export item", async () => {
	// Arrange
	serveIberiaWithBase();
	serveFormats(fileFormat("pypsa-netcdf", { can_export: false }));
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Act
	const menu = await openNetworkActions();

	// Assert
	await within(menu).findByRole("menuitem", { name: "Delete network" });
	expect(
		within(menu).queryByRole("menuitem", { name: /^Export as/ }),
	).not.toBeInTheDocument();
});

test("while the formats are read, the menu says so and offers no export", async () => {
	// Arrange
	serveIberiaWithBase();
	server.use(
		http.get("*/capabilities", async () => {
			await delay("infinite");
			return HttpResponse.json({});
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Act
	const menu = await openNetworkActions();

	// Assert
	expect(
		await within(menu).findByRole("menuitem", {
			name: "Reading which files this server exports.",
		}),
	).toHaveAttribute("aria-disabled", "true");
	expect(
		within(menu).queryByRole("menuitem", { name: /^Export as/ }),
	).not.toBeInTheDocument();
});

test("a failed read of the formats says so in the menu, and Try again reads them again", async () => {
	// Arrange
	serveIberiaWithBase();
	server.use(
		http.get("*/capabilities", () =>
			problemResponse(503, "unavailable", "The server is busy."),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	const menu = await openNetworkActions();
	expect(
		await within(menu).findByRole("group", {
			name: "Could not read which files this server exports.",
		}),
	).toBeInTheDocument();
	expect(
		within(menu).queryByRole("menuitem", { name: /^Export as/ }),
	).not.toBeInTheDocument();
	serveFormats(fileFormat("pypsa-netcdf", { can_export: true }));

	// Act
	await userEvent.click(
		within(menu).getByRole("menuitem", { name: "Try again" }),
	);

	// Assert
	expect(
		await within(menu).findByRole("menuitem", {
			name: "Export as PyPSA NetCDF (.nc)",
		}),
	).toBeInTheDocument();
	expect(
		within(menu).queryByRole("group", {
			name: "Could not read which files this server exports.",
		}),
	).not.toBeInTheDocument();
});

test("formats already read still offer the export after a later read fails", async () => {
	// Arrange
	serveIberiaWithBase();
	const { queryClient } = await renderWithRouter({
		initialLocation: NETWORK_PAGE,
	});
	await within(await openNetworkActions()).findByRole("menuitem", {
		name: "Export as PyPSA NetCDF (.nc)",
	});
	await userEvent.keyboard("{Escape}");
	server.use(
		http.get("*/capabilities", () =>
			problemResponse(503, "unavailable", "The server is busy."),
		),
	);
	await act(() =>
		queryClient.refetchQueries({ queryKey: getGetCapabilitiesQueryKey() }),
	);
	expect(queryClient.getQueryState(getGetCapabilitiesQueryKey())?.status).toBe(
		"error",
	);

	// Act
	const menu = await openNetworkActions();

	// Assert
	expect(
		await within(menu).findByRole("menuitem", {
			name: "Export as PyPSA NetCDF (.nc)",
		}),
	).toBeInTheDocument();
	expect(
		within(menu).queryByRole("menuitem", { name: "Try again" }),
	).not.toBeInTheDocument();
});

test("the networks grid's row offers the export", async () => {
	// Arrange
	serveIberiaWithBase();
	await renderWithRouter({ initialLocation: "/projects/Iberia%202035" });
	const actions = within(
		await screen.findByTestId(gridTestId.cell("iberia-highvre", "actions")),
	);

	// Act
	await userEvent.click(
		actions.getByRole("button", { name: "iberia-highvre actions" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", {
			name: "Export as PyPSA NetCDF (.nc)",
		}),
	).toBeInTheDocument();
});

test("the explorer's network row offers the export", async () => {
	// Arrange
	serveIberiaWithBase();
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Act
	await userEvent.click(
		await tree().findByRole("button", { name: "iberia-base actions" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", {
			name: "Export as PyPSA NetCDF (.nc)",
		}),
	).toBeInTheDocument();
});

test("the export starts a job for the shown version, shows its progress and downloads the file", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	const sent = arrangeExport(QUEUED, RUNNING, SUCCEEDED);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Act
	await exportAsPyPSA();

	// Assert
	expect(await screen.findByText("Exporting iberia-base.")).toBeVisible();
	expect(sent.map((url) => url.pathname)).toEqual([
		"/api/projects/Iberia%202035/networks/iberia-base:export",
	]);
	expect(Object.fromEntries(sent[0]?.searchParams ?? [])).toEqual({
		format: "pypsa-netcdf",
		version: "iberia-base-v1",
	});
	expect(downloads).toEqual([]);

	// Act
	await tick();
	await tick();

	// Assert
	expect(await screen.findByText("Exported iberia-base.nc.")).toBeVisible();
	expect(screen.queryByText("Exporting iberia-base.")).not.toBeInTheDocument();
	expect(downloads.map(({ url, fileName }) => ({ url, fileName }))).toEqual([
		{ url: "/api/exports/e-1/file", fileName: "iberia-base.nc" },
	]);
});

test("an export whose file is gone downloads nothing and offers to export again", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	const sent = arrangeExport(QUEUED, FILE_GONE);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();

	// Act
	await tick();

	// Assert
	expect(
		await screen.findByText(
			"The file of iberia-base.nc is no longer on the server.",
		),
	).toBeVisible();
	expect(downloads).toEqual([]);

	// Act
	await userEvent.click(
		await screen.findByRole("button", { name: "Export again" }),
	);

	// Assert
	expect(sent).toHaveLength(2);
	expect(await screen.findByText("Exporting iberia-base.")).toBeVisible();
});

test("an export that fails says why, and downloads nothing", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	arrangeExport(
		QUEUED,
		networkExport("e-1", {
			status: "failed",
			failure_reason: "network-file-unwritable",
			error: "the writer refused the network",
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();

	// Act
	await tick();

	// Assert
	expect(
		await screen.findByText("Could not export iberia-base."),
	).toBeVisible();
	expect(
		screen.getByText("PyPSA could not write this network to a file."),
	).toBeVisible();
	expect(downloads).toEqual([]);
});

// Only the Calliope writer locates a problem, so a refused export is a Calliope one.
// The message and the listing are the server's own, read off the export of a network
// holding the constraint `backend/tests/contract/calliope_export_problems.py` writes.
const UNRESOLVED_CONSTRAINT: LocatedMessage = {
	type: "constraint-unresolved",
	component_type: "constraints",
	name: "ghost",
	attribute: "expression",
	message:
		"The constraint holds no decision variable: every quantity in it matches nothing, " +
		"so it cannot constrain the solve. Correct the constraint, or take it off the " +
		"network, then export it again.",
};

const UNRESOLVED_LISTING =
	"this format cannot write 1 part of this network: constraints.ghost.expression: " +
	UNRESOLVED_CONSTRAINT.message;

const CALLIOPE_REFUSED =
	"calliope refused the model: Must define at least one timeseries data input in a " +
	"Calliope model.";

// The export of a Calliope network, as the server answers it from the submit onwards.
const CALLIOPE_QUEUED = networkExport("e-1", {
	name: "iberia-base",
	framework: "Calliope",
	format: "calliope-netcdf",
	file_name: "iberia-base.nc",
});

function refusedWrite(problems: LocatedMessage[], error: string) {
	return networkExport("e-1", {
		...CALLIOPE_QUEUED,
		status: "failed",
		failure_reason: "network-file-unwritable",
		error,
		problems,
	});
}

function serveCalliopeNetwork() {
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			Response.json(
				network("Iberia 2035", "iberia-base", { framework: "Calliope" }),
			),
		),
	);
	serveFormats(
		fileFormat("calliope-netcdf", {
			framework: "Calliope",
			title: "Calliope NetCDF",
			can_export: true,
		}),
	);
}

async function exportAsCalliope() {
	const menu = await openNetworkActions();
	await userEvent.click(
		await within(menu).findByRole("menuitem", {
			name: "Export as Calliope NetCDF (.nc)",
		}),
	);
}

async function failTheExport(failed: NetworkExport) {
	pollEveryTick();
	serveIberiaWithBase();
	serveCalliopeNetwork();
	arrangeExport(CALLIOPE_QUEUED, failed);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsCalliope();
	await tick();
	expect(
		await screen.findByText("Could not export iberia-base."),
	).toBeVisible();
}

test("a refused export opens its problems with Show details", async () => {
	// Arrange
	await failTheExport(
		refusedWrite([UNRESOLVED_CONSTRAINT], UNRESOLVED_LISTING),
	);

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(await screen.findByRole("button", { name: "Show details" }));

	// Assert
	const detail = within(
		await screen.findByRole("dialog", { name: "Could not export iberia-base" }),
	);
	expect(
		detail.getByText(
			`constraints 'ghost' expression: ${UNRESOLVED_CONSTRAINT.message}`,
		),
	).toBeInTheDocument();
	expect(detail.queryByText(UNRESOLVED_LISTING)).not.toBeInTheDocument();
	expect(
		detail.queryByRole("button", { name: "Technical detail" }),
	).not.toBeInTheDocument();
});

test("a refused export that located nothing keeps the server's text in the detail", async () => {
	// Arrange
	await failTheExport(refusedWrite([], CALLIOPE_REFUSED));

	// Act
	fireEvent.click(await screen.findByRole("button", { name: "Show details" }));

	// Assert
	const detail = within(
		await screen.findByRole("dialog", { name: "Could not export iberia-base" }),
	);
	await userEvent.click(
		detail.getByRole("button", { name: "Technical detail" }),
	);
	expect(detail.getByText(CALLIOPE_REFUSED)).toBeInTheDocument();
});

test("an export that went over its memory limit shows the limit in the detail", async () => {
	// Arrange
	// The server's own text, which names a limit the toast's sentence does not.
	const OVER_THE_LIMIT = "the export went over its memory limit of 4.0 GiB";
	pollEveryTick();
	serveIberiaWithBase();
	arrangeExport(
		QUEUED,
		networkExport("e-1", {
			status: "failed",
			failure_reason: "out-of-memory",
			error: OVER_THE_LIMIT,
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();
	await tick();
	expect(
		await screen.findByText("The export ran out of memory."),
	).toBeVisible();

	// Act
	fireEvent.click(await screen.findByRole("button", { name: "Show details" }));

	// Assert
	const detail = within(
		await screen.findByRole("dialog", { name: "Could not export iberia-base" }),
	);
	await userEvent.click(
		detail.getByRole("button", { name: "Technical detail" }),
	);
	expect(detail.getByText(OVER_THE_LIMIT)).toBeInTheDocument();
});

test("a failure whose words are all the server said offers no details", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	arrangeExport(
		QUEUED,
		networkExport("e-1", {
			status: "failed",
			failure_reason: "unknown",
			error: "the export failed unexpectedly; the server log holds the cause",
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();

	// Act
	await tick();

	// Assert
	expect(
		await screen.findByText("The export failed. The server log says why."),
	).toBeVisible();
	expect(
		screen.queryByRole("button", { name: "Show details" }),
	).not.toBeInTheDocument();
});

test("an export the server refuses says why", async () => {
	// Arrange
	serveIberiaWithBase();
	server.use(
		http.post("*/projects/:project/networks/:action", () =>
			problemResponse(
				422,
				"unknown-file-format",
				"No format named 'pypsa-netcdf' writes PyPSA networks.",
			),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Act
	await exportAsPyPSA();

	// Assert
	expect(
		await screen.findByText("Could not export iberia-base."),
	).toBeVisible();
	expect(
		screen.getByText("No format named 'pypsa-netcdf' writes PyPSA networks."),
	).toBeVisible();
});

test("an export whose progress cannot be read says it may still be running", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	arrangeExport(QUEUED);
	server.use(
		http.get("*/exports/:id", () => Response.json({}, { status: 500 })),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();

	// Act
	await tick();
	await tick();
	await tick();

	// Assert
	expect(
		await screen.findByText(
			"Could not check on the export. It may still be running.",
		),
	).toBeVisible();
});

test("a Calliope network offers its own format", async () => {
	// Arrange
	serveIberiaWithBase();
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			Response.json(
				network("Iberia 2035", "iberia-base", { framework: "Calliope" }),
			),
		),
	);
	serveFormats(
		fileFormat("pypsa-netcdf", { can_export: true }),
		fileFormat("calliope-netcdf", {
			framework: "Calliope",
			title: "Calliope NetCDF",
			can_export: true,
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });

	// Act
	const menu = await openNetworkActions();

	// Assert
	expect(
		await within(menu).findByRole("menuitem", {
			name: "Export as Calliope NetCDF (.nc)",
		}),
	).toBeInTheDocument();
	expect(
		within(menu).queryByRole("menuitem", {
			name: "Export as PyPSA NetCDF (.nc)",
		}),
	).not.toBeInTheDocument();
});

test("Cancel on the export's toast cancels it, and the outcome says so", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	arrangeExport(QUEUED, RUNNING, CANCELLED);
	const cancels: string[] = [];
	server.use(
		http.post("*/exports/:id\\:cancel", ({ params }) => {
			cancels.push(String(params.id));
			return HttpResponse.json(CANCELLED, { status: 202 });
		}),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();
	expect(await screen.findByText("Exporting iberia-base.")).toBeVisible();

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
	await tick();
	await tick();

	// Assert
	expect(cancels).toEqual(["e-1"]);
	expect(
		await screen.findByText("The export of iberia-base was cancelled."),
	).toBeVisible();
	expect(downloads).toEqual([]);
});

test("an export cancelled elsewhere stops the poll and says it was cancelled", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	arrangeExport(QUEUED, CANCELLED);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();

	// Act
	await tick();

	// Assert
	expect(
		await screen.findByText("The export of iberia-base was cancelled."),
	).toBeVisible();
	expect(downloads).toEqual([]);
});

test("an ended export's toast offers no Cancel", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	arrangeExport(QUEUED, SUCCEEDED);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();

	// Act
	await tick();

	// Assert
	expect(await screen.findByText("Exported iberia-base.nc.")).toBeVisible();
	expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
});

test("a cancel the server refuses says why", async () => {
	// Arrange
	pollEveryTick();
	serveIberiaWithBase();
	arrangeExport(QUEUED, SUCCEEDED);
	server.use(
		http.post("*/exports/:id\\:cancel", () =>
			problemResponse(
				409,
				"export-finished",
				"export 'e-1' cannot be cancelled: it has succeeded",
			),
		),
	);
	await renderWithRouter({ initialLocation: NETWORK_PAGE });
	await exportAsPyPSA();
	expect(await screen.findByText("Exporting iberia-base.")).toBeVisible();

	// Act
	await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));

	// Assert
	expect(
		await screen.findByText(
			"The export had finished, so it was not cancelled.",
		),
	).toBeVisible();
});
