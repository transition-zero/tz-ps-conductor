import { File as NodeFile } from "node:buffer";
import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import {
	getCreateNetworkMockHandler,
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
	getListNetworkVersionsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay, HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import {
	capabilitiesWithFormats,
	componentTypeSummary,
	componentTypeSummaryPage,
	fileFormat,
	keptProblems,
	keptWarnings,
	MAX_KEPT_PROBLEMS,
	MISALIGNED_SERIES,
	moreProblems,
	network,
	networkImport,
	networkPage,
	project,
	projectPage,
	REFUSED_LINK_BUS,
	SERIES_LEFT_OUT,
	SKIPPED_ROW,
	STRIPPED_REFUSAL,
	STRUCTURED_TIMESTEPS,
	UNREADABLE_WORDS,
	UNSHOWN_ERROR,
	VALUE_LEFT_OUT,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const IMPORTED = network("Sandbox", "example_3", {
	component_counts: { buses: 3, generators: 4 },
	timesteps: ["2015-01-01T00:00", "2015-01-01T01:00", "2015-01-01T02:00"],
});

const QUEUED = networkImport("i-1");
const RUNNING = networkImport("i-1", {
	status: "running",
	started_at: "2026-10-09T09:00:01Z",
});
const SUCCEEDED = networkImport("i-1", {
	status: "succeeded",
	started_at: "2026-10-09T09:00:01Z",
	finished_at: "2026-10-09T09:00:04Z",
	network: IMPORTED,
	warnings: [SKIPPED_ROW],
});

const PYPSA_NETCDF = fileFormat("pypsa-netcdf");
const CALLIOPE_NETCDF = fileFormat("calliope-netcdf", {
	framework: "Calliope",
	title: "Calliope NetCDF",
});
const PYPSA_HDF5 = fileFormat("pypsa-hdf5", {
	title: "PyPSA HDF5",
	file_extension: ".h5",
});
const PYPSA_ARCHIVE = fileFormat("pypsa-archive", {
	title: "PyPSA archive",
	can_import: false,
	can_export: true,
});
const CALLIOPE_YAML = fileFormat("calliope-yaml", {
	framework: "Calliope",
	title: "Calliope model.yaml",
	file_extension: ".yaml",
	can_import: false,
	can_export: false,
});

// An import that ends at once, so no poll outlives the test.
const NOT_STARTED = networkImport("i-1", {
	status: "failed",
	failure_reason: "dispatch-error",
});

afterEach(() => {
	vi.useRealTimers();
});

function pollEveryTick() {
	vi.useFakeTimers({ shouldAdvanceTime: true });
}

async function tick(ms = 2_000) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

interface Sent {
	query: URLSearchParams;
	fileName: string | null;
}

// Answers the upload with `accepted`, then each read of the import with the
// statuses in turn, the last for every later read.
function arrangeImport(
	accepted: NetworkImport,
	...reads: NetworkImport[]
): Sent[] {
	const sent: Sent[] = [];
	let read = 0;
	server.use(
		http.post("*/projects/:project/networks:import", async ({ request }) => {
			// Read as text: under jsdom, Node's multipart parser fails on this body.
			const body = await request.text();
			sent.push({
				query: new URL(request.url).searchParams,
				fileName: /name="file"; filename="([^"]*)"/.exec(body)?.[1] ?? null,
			});
			return HttpResponse.json(accepted, { status: 202 });
		}),
		http.get("*/imports/:id", () => {
			const body = reads[Math.min(read, reads.length - 1)];
			read += 1;
			return HttpResponse.json(body);
		}),
	);
	return sent;
}

function arrangeLanding() {
	server.use(
		getGetNetworkMockHandler(IMPORTED),
		getListNetworkVersionsMockHandler({ items: [] }),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "example_3-v1",
			series: {},
		}),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Bus", "buses"),
				componentTypeSummary("Generator", "generators"),
				componentTypeSummary("Load", "loads"),
			]),
		),
	);
}

// Node's own File: the fetch MSW answers cannot read the bytes of jsdom's.
function ncFile(name = "example_3.nc", size?: number) {
	const file = new NodeFile(["CDF\u0001"], name) as unknown as File;
	if (size !== undefined) {
		Object.defineProperty(file, "size", { value: size });
	}
	return file;
}

async function openLoadDialog(listed = networkPage([])) {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworksMockHandler(listed),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await userEvent.click(
		(
			await screen.findAllByRole("button", { name: "New network" })
		)[0] as HTMLElement,
	);
	const dialog = await screen.findByRole("dialog", {
		name: "New network",
	});
	await userEvent.click(
		within(dialog).getByRole("tab", { name: "Load a network" }),
	);
	return dialog;
}

async function chooseFile(dialog: HTMLElement, file = ncFile()) {
	await userEvent.upload(
		within(dialog).getByLabelText("Network file", { selector: "input" }),
		file,
	);
}

async function submitImport(dialog: HTMLElement) {
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Import network" }),
	);
}

test("loading a network file swaps the time axis for a file and suggests the file's stem as the name", async () => {
	// Arrange
	const dialog = await openLoadDialog(
		networkPage([network("Sandbox", "Example_3")]),
	);
	expect(
		within(dialog).getByText(/^Drop a \.nc file of up to 1 GiB here, or/),
	).toBeInTheDocument();
	expect(
		within(dialog).queryByText("A NetCDF (.nc) file of up to 1 GiB."),
	).not.toBeInTheDocument();

	// Act
	await chooseFile(dialog);

	// Assert
	expect(within(dialog).queryByLabelText("Count")).not.toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).toHaveValue("example_3 2");
});

test("an import uploads the file, shows Importing… while it runs, and lands on the network with a summary", async () => {
	// Arrange
	pollEveryTick();
	const sent = arrangeImport(QUEUED, RUNNING, SUCCEEDED);
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await userEvent.type(
		within(dialog).getByLabelText("Description"),
		"From the PyPSA example",
	);

	// Act
	await submitImport(dialog);

	// Assert
	expect(
		await within(dialog).findByRole("button", { name: /Importing…/ }),
	).toBeDisabled();
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.query.get("name")).toBe("example_3");
	expect(sent[0]?.query.get("format")).toBe("pypsa-netcdf");
	expect(sent[0]?.query.get("description")).toBe("From the PyPSA example");
	expect(sent[0]?.fileName).toBe("example_3.nc");

	// Act
	await tick();
	await tick();

	// Assert
	expect(
		await screen.findByRole("heading", { name: "example_3" }),
	).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	const summary = await screen.findByRole("status", {
		name: "Imported example_3.nc",
	});
	await waitFor(() => expect(summary).toHaveTextContent("Bus3"));
	expect(summary).toHaveTextContent("Generator4");
	expect(summary).toHaveTextContent(
		"3 timesteps, 2015-01-01T00:00 to 2015-01-01T02:00",
	);
	expect(summary).toHaveTextContent(`1 warningCarrier: ${SKIPPED_ROW.message}`);
});

test("a poll that fails once is tried again and the import still lands", async () => {
	// Arrange
	pollEveryTick();
	let reads = 0;
	server.use(
		http.post("*/projects/:project/networks:import", () =>
			HttpResponse.json(QUEUED, { status: 202 }),
		),
		http.get("*/imports/:id", () => {
			reads += 1;
			return reads === 1
				? new HttpResponse(null, { status: 502 })
				: HttpResponse.json(SUCCEEDED);
		}),
	);
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();
	await tick();

	// Assert
	expect(
		await screen.findByRole("heading", { name: "example_3" }),
	).toBeInTheDocument();
});

test("polls that keep failing say the import may still be running", async () => {
	// Arrange
	pollEveryTick();
	server.use(
		http.post("*/projects/:project/networks:import", () =>
			HttpResponse.json(QUEUED, { status: 202 }),
		),
		http.get("*/imports/:id", () => new HttpResponse(null, { status: 502 })),
	);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();
	await tick();
	await tick();

	// Assert
	expect(await within(dialog).findByText(/may still be running/)).toBeVisible();
});

test("the Imported summary is dismissed", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, SUCCEEDED);
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await submitImport(dialog);
	await tick();
	const summary = await screen.findByRole("status", {
		name: "Imported example_3.nc",
	});

	// Act
	await userEvent.click(
		within(summary).getByRole("button", { name: "Dismiss" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("status", { name: "Imported example_3.nc" }),
		).not.toBeInTheDocument(),
	);
	expect(
		screen.getByRole("heading", { name: "example_3" }),
	).toBeInTheDocument();
});

test.each([
	{
		status: 409,
		slug: "network-exists",
		detail: "A network named example_3 already exists.",
		field: "Name",
	},
	{
		status: 422,
		slug: "unknown-file-format",
		detail:
			"This server cannot import network files in the format 'pypsa-netcdf'.",
		field: "Format",
	},
	{
		status: 413,
		slug: "file-too-large",
		detail: "The file is larger than the server takes.",
		field: "Network file",
	},
])(
	"a $status $slug refusal is shown on the $field field",
	async ({ status, slug, detail, field }) => {
		// Arrange
		server.use(
			http.post("*/projects/:project/networks:import", () =>
				problemResponse(status, slug, detail),
			),
		);
		const dialog = await openLoadDialog();
		await chooseFile(dialog);

		// Act
		await submitImport(dialog);

		// Assert
		expect(await within(dialog).findByText(detail)).toBeInTheDocument();
		expect(
			within(dialog).getByLabelText(field, {
				selector: "input, [role=combobox]",
			}),
		).toHaveAttribute("aria-invalid", "true");
	},
);

test("an unknown-framework refusal of an import is shown above the fields", async () => {
	// Arrange
	server.use(
		http.post("*/projects/:project/networks:import", () =>
			problemResponse(422, "unknown-framework", "No framework named 'PyPSA'."),
		),
	);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);

	// Assert
	expect(
		await within(dialog).findByText("No framework named 'PyPSA'."),
	).toBeInTheDocument();
	expect(
		within(dialog).getByLabelText("Format", { selector: "[role=combobox]" }),
	).not.toHaveAttribute("aria-invalid", "true");
});

test("the Format list offers each format the server imports for the file's extension, PyPSA's chosen first", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(
			capabilitiesWithFormats([
				CALLIOPE_NETCDF,
				PYPSA_ARCHIVE,
				PYPSA_HDF5,
				PYPSA_NETCDF,
			]),
		),
	);
	const sent = arrangeImport(NOT_STARTED);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	expect(within(dialog).getByLabelText("Format")).toHaveTextContent(
		"PyPSA NetCDF",
	);

	// Act
	await userEvent.click(within(dialog).getByLabelText("Format"));
	const offered = await screen.findAllByRole("option");
	await userEvent.click(
		screen.getByRole("option", { name: "Calliope NetCDF" }),
	);
	await submitImport(dialog);

	// Assert
	expect(offered.map((option) => option.textContent)).toEqual([
		"Calliope NetCDF",
		"PyPSA NetCDF",
	]);
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.query.get("format")).toBe("calliope-netcdf");
});

test("a file of another extension is offered only the formats of that extension", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(
			capabilitiesWithFormats([PYPSA_HDF5, PYPSA_NETCDF]),
		),
	);
	const sent = arrangeImport(NOT_STARTED);
	const dialog = await openLoadDialog();
	expect(
		await within(dialog).findByText(
			/^Drop a \.h5 or \.nc file of up to 1 GiB here, or/,
		),
	).toBeInTheDocument();
	await chooseFile(dialog, ncFile("example_3.h5"));

	// Act
	await userEvent.click(within(dialog).getByLabelText("Format"));
	const offered = await screen.findAllByRole("option");
	await userEvent.click(screen.getByRole("option", { name: "PyPSA HDF5" }));
	await submitImport(dialog);

	// Assert
	expect(offered.map((option) => option.textContent)).toEqual(["PyPSA HDF5"]);
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.query.get("format")).toBe("pypsa-hdf5");
});

test("with no format the server imports, Load a network says the server cannot import files", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(capabilitiesWithFormats([PYPSA_ARCHIVE])),
	);

	// Act
	const dialog = await openLoadDialog();

	// Assert
	expect(
		await within(dialog).findByText("This server cannot import network files."),
	).toBeInTheDocument();
	expect(
		within(dialog).queryByLabelText("Network file", { selector: "input" }),
	).not.toBeInTheDocument();
	expect(
		within(dialog).getByRole("button", { name: "Import network" }),
	).toBeDisabled();
});

test("while the formats are read, Load a network says so and takes no file", async () => {
	// Arrange
	server.use(
		http.get("*/capabilities", async () => {
			await delay("infinite");
			return HttpResponse.json({});
		}),
	);

	// Act
	const dialog = await openLoadDialog();

	// Assert
	expect(
		await within(dialog).findByText("Reading which files this server imports."),
	).toBeInTheDocument();
	expect(
		within(dialog).queryByText("This server cannot import network files."),
	).not.toBeInTheDocument();
	expect(
		within(dialog).queryByLabelText("Network file", { selector: "input" }),
	).not.toBeInTheDocument();
	expect(
		within(dialog).getByRole("button", { name: "Import network" }),
	).toBeDisabled();
});

test("a failed read of the formats says so in Load a network, and Try again reads them again", async () => {
	// Arrange
	let failing = true;
	server.use(
		http.get("*/capabilities", () =>
			failing
				? problemResponse(503, "unavailable", "The server is busy.")
				: undefined,
		),
	);
	const dialog = await openLoadDialog();
	expect(
		await within(dialog).findByText(
			"Could not read which files this server imports.",
		),
	).toBeInTheDocument();
	expect(
		within(dialog).queryByText("This server cannot import network files."),
	).not.toBeInTheDocument();
	expect(
		within(dialog).getByRole("button", { name: "Import network" }),
	).toBeDisabled();

	// Act
	failing = false;
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Try again" }),
	);

	// Assert
	expect(
		await within(dialog).findByText(
			/^Drop a \.nc file of up to 1 GiB here, or/,
		),
	).toBeInTheDocument();
	expect(
		within(dialog).getByRole("button", { name: "Import network" }),
	).toBeEnabled();
});

test.each([
	{ location: "query.name", field: "Name" },
	{ location: "body.file", field: "Network file" },
])(
	"a validation refusal at $location is shown on the $field field",
	async ({ location, field }) => {
		// Arrange
		server.use(
			http.post("*/projects/:project/networks:import", () =>
				problemResponse(422, "validation-failed", "The request is invalid.", {
					errors: [{ location, message: "This value is not allowed." }],
				}),
			),
		);
		const dialog = await openLoadDialog();
		await chooseFile(dialog);

		// Act
		await submitImport(dialog);

		// Assert
		expect(
			await within(dialog).findByText("This value is not allowed."),
		).toBeInTheDocument();
		expect(
			within(dialog).getByLabelText(field, {
				selector: "input, [role=combobox]",
			}),
		).toHaveAttribute("aria-invalid", "true");
	},
);

test("a file over 1 GiB is refused before it is sent", async () => {
	// Arrange
	const sent = arrangeImport(QUEUED);
	const dialog = await openLoadDialog();
	await chooseFile(dialog, ncFile("huge.nc", 2 ** 30 + 1));

	// Act
	await submitImport(dialog);

	// Assert
	expect(
		await within(dialog).findByText(
			"The file is larger than 1 GiB, the most the server takes.",
		),
	).toBeInTheDocument();
	expect(sent).toHaveLength(0);
});

test("a file that is not .nc, chosen past the picker's filter, is refused before it is sent", async () => {
	// Arrange
	const user = userEvent.setup({ applyAccept: false });
	const sent = arrangeImport(QUEUED);
	const dialog = await openLoadDialog();
	await user.upload(
		within(dialog).getByLabelText("Network file", { selector: "input" }),
		ncFile("notes.csv"),
	);

	// Act
	await submitImport(dialog);

	// Assert
	expect(
		await within(dialog).findByText("notes.csv is not a .nc file."),
	).toBeInTheDocument();
	expect(sent).toHaveLength(0);
});

test("a file of a format the server cannot import names the format that reads it", async () => {
	// Arrange
	const user = userEvent.setup({ applyAccept: false });
	server.use(
		getGetCapabilitiesMockHandler(
			capabilitiesWithFormats([PYPSA_NETCDF, CALLIOPE_YAML]),
		),
	);
	const sent = arrangeImport(QUEUED);
	const dialog = await openLoadDialog();
	await user.upload(
		within(dialog).getByLabelText("Network file", { selector: "input" }),
		ncFile("model.yaml"),
	);

	// Act
	await submitImport(dialog);

	// Assert
	expect(
		await within(dialog).findByText(
			"model.yaml is a Calliope model.yaml file, which this server cannot import. Upload a .nc file instead.",
		),
	).toBeInTheDocument();
	expect(sent).toHaveLength(0);
});

test("a .NC file in capitals is sent", async () => {
	// Arrange
	const user = userEvent.setup({ applyAccept: false });
	const sent = arrangeImport(
		networkImport("i-1", {
			status: "failed",
			failure_reason: "dispatch-error",
		}),
	);
	const dialog = await openLoadDialog();
	await user.upload(
		within(dialog).getByLabelText("Network file", { selector: "input" }),
		ncFile("MODEL.NC"),
	);

	// Act
	await submitImport(dialog);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]?.fileName).toBe("MODEL.NC");
	expect(
		await within(dialog).findByText(
			"The server could not start the import. Try again.",
		),
	).toBeInTheDocument();
	expect(sent[0]?.fileName).toBe("MODEL.NC");
});

test("no file chosen is refused before anything is sent", async () => {
	// Arrange
	const sent = arrangeImport(QUEUED);
	const dialog = await openLoadDialog();

	// Act
	await submitImport(dialog);

	// Assert
	expect(
		await within(dialog).findByText("Choose a .nc file"),
	).toBeInTheDocument();
	expect(sent).toHaveLength(0);
});

test("a failed import is shown in the dialog in plain words, and can be tried again", async () => {
	// Arrange
	pollEveryTick();
	const sent = arrangeImport(
		QUEUED,
		networkImport("i-1", {
			status: "failed",
			finished_at: "2026-10-09T09:00:02Z",
			failure_reason: "network-file-unreadable",
			load_failure_reason: "unreadable_content",
			error: UNREADABLE_WORDS,
		}),
	);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	const failure = await within(dialog).findByRole("alert");
	expect(failure).toHaveTextContent("Could not import example_3.nc");
	expect(failure).toHaveTextContent(UNREADABLE_WORDS);
	expect(screen.getByRole("dialog", { name: "New network" })).toBe(dialog);

	// Act
	await submitImport(dialog);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
});

test("an import that could not be started is shown without polling", async () => {
	// Arrange
	let reads = 0;
	server.use(
		http.post("*/projects/:project/networks:import", () =>
			HttpResponse.json(
				networkImport("i-1", {
					status: "failed",
					failure_reason: "dispatch-error",
					error: "the import could not be queued to run",
				}),
				{ status: 202 },
			),
		),
		http.get("*/imports/:id", () => {
			reads += 1;
			return HttpResponse.json(QUEUED);
		}),
	);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The server could not start the import. Try again.",
	);
	expect(reads).toBe(0);
});

test("a name taken while the import waited is shown on the name field with another suggested", async () => {
	// Arrange
	pollEveryTick();
	let listed = networkPage([]);
	server.use(
		http.post("*/projects/:project/networks:import", () => {
			listed = networkPage([network("Sandbox", "seville")]);
			return HttpResponse.json(QUEUED, { status: 202 });
		}),
		http.get("*/imports/:id", () =>
			HttpResponse.json(
				networkImport("i-1", {
					status: "failed",
					failure_reason: "network-exists",
					name: "seville",
					error: "network already exists for project 'Sandbox', name 'seville'",
				}),
			),
		),
	);
	const dialog = await openLoadDialog();
	server.use(getListNetworksMockHandler(() => listed));
	await chooseFile(dialog);
	const name = within(dialog).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "seville");

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	expect(
		await within(dialog).findByText(
			"seville was taken while the import waited. seville 2 is free.",
		),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).toHaveValue("seville 2");
});

test("an import carries on after the dialog is closed, and says when it lands", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, RUNNING, SUCCEEDED);
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await submitImport(dialog);
	await within(dialog).findByRole("button", { name: /Importing…/ });

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Continue in background" }),
	);

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
	expect(await screen.findByText("Importing example_3.nc.")).toBeVisible();

	// Act
	await tick();
	await tick();

	// Assert
	expect(await screen.findByText("Imported example_3.")).toBeInTheDocument();
	expect(screen.queryByText("Importing example_3.nc.")).not.toBeInTheDocument();

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(screen.getByRole("button", { name: "Open" }));

	// Assert
	expect(
		await screen.findByRole("status", { name: "Imported example_3.nc" }),
	).toBeInTheDocument();
});

test("an import that fails after the dialog is closed says so", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(
		QUEUED,
		networkImport("i-1", {
			status: "failed",
			failure_reason: "network-file-unreadable",
			load_failure_reason: "unreadable_content",
			error: UNREADABLE_WORDS,
		}),
	);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await submitImport(dialog);
	await within(dialog).findByRole("button", { name: /Importing…/ });
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Continue in background" }),
	);

	// Act
	await tick();

	// Assert
	expect(
		await screen.findByText("Could not import example_3.nc."),
	).toBeInTheDocument();
	expect(screen.getByText(UNREADABLE_WORDS)).toBeInTheDocument();
});

test("a name taken while a closed dialog's import waited offers Import as the next free name, which imports again with its description", async () => {
	// Arrange
	pollEveryTick();
	let listed = networkPage([]);
	const sent: Sent[] = [];
	server.use(
		http.post("*/projects/:project/networks:import", async ({ request }) => {
			const body = await request.text();
			const query = new URL(request.url).searchParams;
			sent.push({
				query,
				fileName: /name="file"; filename="([^"]*)"/.exec(body)?.[1] ?? null,
			});
			listed = networkPage([network("Sandbox", "seville")]);
			return HttpResponse.json(
				networkImport(`i-${sent.length}`, { name: query.get("name") ?? "" }),
				{ status: 202 },
			);
		}),
		http.get("*/imports/i-1", () =>
			HttpResponse.json(
				networkImport("i-1", {
					status: "failed",
					failure_reason: "network-exists",
					name: "seville",
					error: "network already exists for project 'Sandbox', name 'seville'",
				}),
			),
		),
		http.get("*/imports/i-2", () =>
			HttpResponse.json(
				networkImport("i-2", {
					status: "succeeded",
					name: "seville 2",
					network: network("Sandbox", "seville 2"),
				}),
			),
		),
	);
	const dialog = await openLoadDialog();
	server.use(getListNetworksMockHandler(() => listed));
	await chooseFile(dialog);
	const name = within(dialog).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "seville");
	await userEvent.type(
		within(dialog).getByLabelText("Description"),
		"Southern Spain",
	);
	await submitImport(dialog);
	await within(dialog).findByRole("button", { name: /Importing…/ });
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Continue in background" }),
	);
	await tick();
	expect(
		await screen.findByText("Could not import example_3.nc."),
	).toBeInTheDocument();
	expect(
		screen.getByText(
			"A network named seville was made while the import waited.",
		),
	).toBeInTheDocument();
	expect(screen.queryByText("Importing example_3.nc.")).not.toBeInTheDocument();

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(
		await screen.findByRole("button", { name: "Import as seville 2" }),
	);
	await tick();

	// Assert
	await waitFor(() => expect(sent).toHaveLength(2));
	expect(sent[1]?.query.get("name")).toBe("seville 2");
	expect(sent[1]?.query.get("format")).toBe("pypsa-netcdf");
	expect(sent[1]?.query.get("description")).toBe("Southern Spain");
	expect(sent[1]?.fileName).toBe("example_3.nc");
	expect(await screen.findByText("Imported seville 2.")).toBeInTheDocument();
});

const TAKEN = networkImport("i-1", {
	status: "failed",
	failure_reason: "network-exists",
	name: "seville",
	error: "network already exists for project 'Sandbox', name 'seville'",
});

// Answers the upload with an import whose name was taken while it waited, and
// each later listing of the project's networks with `listAfterUpload`.
async function arrangeTakenImport(
	listAfterUpload: () => Response | Promise<Response>,
) {
	let uploaded = false;
	server.use(
		http.post("*/projects/:project/networks:import", () => {
			uploaded = true;
			return HttpResponse.json(QUEUED, { status: 202 });
		}),
		http.get("*/imports/:id", () => HttpResponse.json(TAKEN)),
	);
	const dialog = await openLoadDialog();
	server.use(
		http.get("*/projects/:project/networks", () =>
			uploaded ? listAfterUpload() : HttpResponse.json(networkPage([])),
		),
	);
	await chooseFile(dialog);
	const name = within(dialog).getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "seville");
	return dialog;
}

test("a taken name whose free successor cannot be looked up still says the name was taken", async () => {
	// Arrange
	pollEveryTick();
	const dialog = await arrangeTakenImport(() =>
		problemResponse(500, "internal-error", "The server failed."),
	);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	const failure = await within(dialog).findByRole("alert");
	expect(failure).toHaveTextContent(
		"A network named seville was made while the import waited.",
	);
	expect(
		within(dialog).queryByText(/may still be running/),
	).not.toBeInTheDocument();
});

test("a taken name whose free successor cannot be looked up after the dialog closed says the name was taken, with no retry", async () => {
	// Arrange
	pollEveryTick();
	const dialog = await arrangeTakenImport(() =>
		problemResponse(500, "internal-error", "The server failed."),
	);
	await submitImport(dialog);
	await within(dialog).findByRole("button", { name: /Importing…/ });
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Continue in background" }),
	);

	// Act
	await tick();

	// Assert
	expect(
		await screen.findByText("Could not import example_3.nc."),
	).toBeInTheDocument();
	expect(
		screen.getByText(
			"A network named seville was made while the import waited.",
		),
	).toBeInTheDocument();
	expect(screen.queryByText(/may still be running/)).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: /Import as/ }),
	).not.toBeInTheDocument();
});

test("a dialog closed while a taken name's successor is looked up hands the failure to the toast", async () => {
	// Arrange
	pollEveryTick();
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	let looked = false;
	const dialog = await arrangeTakenImport(async () => {
		looked = true;
		await held;
		return HttpResponse.json(networkPage([network("Sandbox", "seville")]));
	});
	await submitImport(dialog);
	await within(dialog).findByRole("button", { name: /Importing…/ });
	await tick();
	await waitFor(() => expect(looked).toBe(true));

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Continue in background" }),
	);
	release();

	// Assert
	expect(
		await screen.findByRole("button", { name: "Import as seville 2" }),
	).toBeInTheDocument();
	expect(screen.queryByText("Importing example_3.nc.")).not.toBeInTheDocument();
});

test("an import that lands while the dialog is open leaves no Importing toast behind", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, SUCCEEDED);
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	expect(
		await screen.findByRole("status", { name: "Imported example_3.nc" }),
	).toBeInTheDocument();
	expect(screen.queryByText("Importing example_3.nc.")).not.toBeInTheDocument();
});

test("switching back from Load a network with no file chosen still creates an empty network", async () => {
	// Arrange
	server.use(
		getCreateNetworkMockHandler(network("Sandbox", "scratch")),
		getGetNetworkMockHandler(network("Sandbox", "scratch")),
	);
	const dialog = await openLoadDialog();
	await submitImport(dialog);
	await within(dialog).findByText("Choose a .nc file");
	await userEvent.click(
		within(dialog).getByRole("tab", { name: "New empty network" }),
	);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Create network" }),
	);

	// Assert
	expect(await screen.findByText("Created scratch.")).toBeInTheDocument();
});

test("an import that left invalid values out counts them and leads to its warnings", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, {
		...SUCCEEDED,
		warnings: [
			...SUCCEEDED.warnings,
			VALUE_LEFT_OUT,
			{ ...SERIES_LEFT_OUT, name: "g1" },
		],
	});
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await submitImport(dialog);
	await tick();
	const summary = await screen.findByRole("status", {
		name: "Imported example_3.nc",
	});

	// Act
	await userEvent.click(
		within(summary).getByRole("button", { name: "See the warnings" }),
	);

	// Assert
	expect(summary).toHaveTextContent(
		"2 values were left unset because they were not valid. Put them right in the grid.",
	);
	expect(
		within(summary).getByRole("list", { name: "3 warnings" }),
	).toHaveFocus();
});

test("an import that dropped warnings says how many were not kept", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, {
		...SUCCEEDED,
		warnings: keptWarnings([SKIPPED_ROW]),
		dropped_warnings: 4812,
	});
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	const summary = await screen.findByRole("status", {
		name: "Imported example_3.nc",
	});
	expect(summary).toHaveTextContent(
		"4,812 more warnings were not kept; the server log holds them all.",
	);
});

test("an import that dropped warnings counts its invalid values as at least those kept", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, {
		...SUCCEEDED,
		warnings: keptWarnings([VALUE_LEFT_OUT, { ...VALUE_LEFT_OUT, name: "g1" }]),
		dropped_warnings: 120,
	});
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	const summary = await screen.findByRole("status", {
		name: "Imported example_3.nc",
	});
	expect(summary).toHaveTextContent(
		"At least 2 values were left unset because they were not valid. Put them right in the grid.",
	);
});

test("an import that dropped no warnings does not mention any", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, SUCCEEDED);
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	const summary = await screen.findByRole("status", {
		name: "Imported example_3.nc",
	});
	expect(summary).not.toHaveTextContent("were not kept");
});

test("an import of a file with no constraints says that the file holds none", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, SUCCEEDED);
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	const summary = await screen.findByRole("status", {
		name: "Imported example_3.nc",
	});
	expect(summary).toHaveTextContent("The file holds no custom constraints.");
});

test("an import that brought constraints in does not say that the file holds none", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, {
		...SUCCEEDED,
		network: {
			...IMPORTED,
			constraints: [
				{
					name: "cap",
					expression: "sum(Generator.p_nom) <= 200",
					description: "",
				},
			],
		},
	});
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	const summary = await screen.findByRole("status", {
		name: "Imported example_3.nc",
	});
	await waitFor(() => expect(summary).toHaveTextContent("Bus3"));
	expect(summary).not.toHaveTextContent("holds no custom constraints");
});

test("a landed import sends network_imported once, succeeded, with no name", async () => {
	// Arrange
	pollEveryTick();
	const track = startUserpilot();
	arrangeImport(QUEUED, RUNNING, SUCCEEDED);
	arrangeLanding();
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();
	await tick();

	// Assert
	await screen.findByRole("heading", { name: "example_3" });
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "succeeded",
	});
});

test("an import cancelled elsewhere stops polling, reads as cancelled, and sends network_imported once, cancelled", async () => {
	// Arrange
	pollEveryTick();
	const track = startUserpilot();
	arrangeImport(
		QUEUED,
		networkImport("i-1", {
			status: "cancelled",
			finished_at: "2026-10-09T09:00:02Z",
		}),
	);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The import was cancelled.",
	);
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "cancelled",
	});
});

test("a failed import sends network_imported once, failed, with its reason", async () => {
	// Arrange
	pollEveryTick();
	const track = startUserpilot();
	arrangeImport(
		QUEUED,
		networkImport("i-1", {
			status: "failed",
			finished_at: "2026-10-09T09:00:02Z",
			failure_reason: "network-file-unreadable",
			load_failure_reason: "unreadable_content",
			error: UNREADABLE_WORDS,
		}),
	);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);

	// Act
	await submitImport(dialog);
	await tick();

	// Assert
	await within(dialog).findByRole("alert");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("network_imported", {
		framework: "pypsa",
		outcome: "failed",
		reason: "network-file-unreadable",
	});
});

// Each problem's text is the server's own; `src/test/fixtures.ts` says where from.
function refusedContent(problems: NetworkImport["problems"]): NetworkImport {
	return networkImport("i-1", {
		status: "failed",
		started_at: "2026-10-09T09:00:01Z",
		finished_at: "2026-10-09T09:00:02Z",
		failure_reason: "invalid-network-values",
		error: UNSHOWN_ERROR,
		problems,
	});
}

const UNREADABLE = networkImport("i-1", {
	status: "failed",
	started_at: "2026-10-09T09:00:01Z",
	finished_at: "2026-10-09T09:00:02Z",
	failure_reason: "network-file-unreadable",
	load_failure_reason: "unreadable_content",
	error: UNREADABLE_WORDS,
});

async function failImportInDialog(failed: NetworkImport) {
	pollEveryTick();
	arrangeImport(QUEUED, failed);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await submitImport(dialog);
	await tick();
	return within(await within(dialog).findByRole("alert"));
}

test("a failed import lists each place in the file it was refused at", async () => {
	// Arrange
	// Act
	const second = { ...REFUSED_LINK_BUS, name: "l1", attribute: "bus1" };
	const failure = await failImportInDialog(
		refusedContent([REFUSED_LINK_BUS, second]),
	);

	// Assert
	expect(
		failure.getByText(`Link 'l0' bus0: ${REFUSED_LINK_BUS.message}`),
	).toBeInTheDocument();
	expect(
		failure.getByText(`Link 'l1' bus1: ${second.message}`),
	).toBeInTheDocument();
});

test("a problem about a series names its component type and attribute, and no component", async () => {
	// Arrange
	// Act
	const failure = await failImportInDialog(refusedContent([MISALIGNED_SERIES]));

	// Assert
	expect(
		failure.getByText(`Generator p_max_pu: ${MISALIGNED_SERIES.message}`),
	).toBeInTheDocument();
	expect(failure.queryByText(/Generator\.\.p_max_pu/)).not.toBeInTheDocument();
});

test("a problem that names no place in the file shows its message alone", async () => {
	// Arrange
	// Act
	const failure = await failImportInDialog(
		refusedContent([STRUCTURED_TIMESTEPS]),
	);

	// Assert
	expect(failure.getByText(STRUCTURED_TIMESTEPS.message)).toBeInTheDocument();
});

test("a file with more problems than the list shows says how many are left", async () => {
	// Arrange
	const beyond = moreProblems(40);

	// Act
	const failure = await failImportInDialog(
		refusedContent([...keptProblems(), beyond]),
	);

	// Assert
	expect(failure.getAllByRole("listitem")).toHaveLength(MAX_KEPT_PROBLEMS + 1);
	expect(failure.getByText(beyond.message)).toBeInTheDocument();
});

test("a long list of problems sits in a scroll area, which bounds the dialog", async () => {
	// Arrange
	// Act
	const failure = await failImportInDialog(refusedContent(keptProblems()));

	// Assert
	expect(failure.getAllByRole("listitem")).toHaveLength(MAX_KEPT_PROBLEMS);
	// jsdom measures every element as zero, so neither the scrolling nor the tab stop
	// the viewport then takes can be seen here. The Playwright journey measures both;
	// this pins the viewport the list sits in.
	expect(
		failure.getByRole("list").closest("[data-slot='scroll-area-viewport']"),
	).not.toBeNull();
});

test("a failed import keeps its warnings in a part that starts closed", async () => {
	// Arrange
	const failure = await failImportInDialog({
		...refusedContent([REFUSED_LINK_BUS]),
		warnings: [SKIPPED_ROW, SERIES_LEFT_OUT],
	});
	const shown = `Carrier: ${SKIPPED_ROW.message}`;
	expect(failure.queryByText(shown)).not.toBeInTheDocument();

	// Act
	await userEvent.click(failure.getByRole("button", { name: "2 warnings" }));

	// Assert
	expect(failure.getByText(shown)).toBeInTheDocument();
	expect(
		failure.getByText(`Generator 'g0' p_max_pu: ${SERIES_LEFT_OUT.message}`),
	).toBeInTheDocument();
});

test("a failed import that dropped warnings says how many it did not keep", async () => {
	// Arrange
	// Act
	const failure = await failImportInDialog({
		...refusedContent([REFUSED_LINK_BUS]),
		warnings: keptWarnings([SKIPPED_ROW]),
		dropped_warnings: 7,
	});
	await userEvent.click(failure.getByRole("button", { name: "500 warnings" }));

	// Assert
	expect(
		failure.getByText(
			"7 more warnings were not kept; the server log holds them all.",
		),
	).toBeInTheDocument();
});

test("the technical detail is left out while the import holds problems", async () => {
	// Arrange
	// Act
	// Act
	const failure = await failImportInDialog(refusedContent([REFUSED_LINK_BUS]));

	// Assert
	expect(
		failure.queryByRole("button", { name: "Technical detail" }),
	).not.toBeInTheDocument();
	expect(failure.queryByText(UNSHOWN_ERROR)).not.toBeInTheDocument();
});

test("an import with no problems holds its technical detail in a closed part, which can be copied", async () => {
	// Arrange
	const copied: string[] = [];
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: (text: string) => {
				copied.push(text);
				return Promise.resolve();
			},
		},
	});
	const failure = await failImportInDialog(
		networkImport("i-1", {
			status: "failed",
			finished_at: "2026-10-09T09:00:02Z",
			failure_reason: "network-file-unreadable",
			error: STRIPPED_REFUSAL,
		}),
	);
	expect(failure.queryByText(STRIPPED_REFUSAL)).not.toBeInTheDocument();

	// Act
	await userEvent.click(
		failure.getByRole("button", { name: "Technical detail" }),
	);

	// Assert
	expect(failure.getByText(STRIPPED_REFUSAL)).toBeInTheDocument();

	// Act
	await userEvent.click(failure.getByRole("button", { name: "Copy" }));

	// Assert
	expect(copied).toEqual([STRIPPED_REFUSAL]);
});

test("a file the reader could not open shows the server's words, and no sentence of the app's own", async () => {
	// Arrange
	// Act
	const failure = await failImportInDialog(UNREADABLE);

	// Assert
	expect(failure.getByText(UNREADABLE_WORDS)).toBeInTheDocument();
	expect(
		failure.queryByText("The file is not a network PyPSA can read."),
	).not.toBeInTheDocument();
});

test("the technical detail is left out when the failure's words are already the server's text", async () => {
	// Arrange
	// Act
	const failure = await failImportInDialog(UNREADABLE);

	// Assert
	expect(failure.getAllByText(UNREADABLE_WORDS)).toHaveLength(1);
	expect(
		failure.queryByRole("button", { name: "Technical detail" }),
	).not.toBeInTheDocument();
});

test("a file the reader could not open offers its words to copy", async () => {
	// Arrange
	const copied: string[] = [];
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: (text: string) => {
				copied.push(text);
				return Promise.resolve();
			},
		},
	});
	const failure = await failImportInDialog(UNREADABLE);

	// Act
	await userEvent.click(failure.getByRole("button", { name: "Copy" }));

	// Assert
	expect(copied).toEqual([UNREADABLE_WORDS]);
});

test("a failed import that located no problem opens the server's text from its toast", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(
		QUEUED,
		networkImport("i-1", {
			status: "failed",
			finished_at: "2026-10-09T09:00:02Z",
			failure_reason: "invalid-network-values",
			error: STRIPPED_REFUSAL,
		}),
	);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await submitImport(dialog);
	await within(dialog).findByRole("button", { name: /Importing…/ });
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Continue in background" }),
	);
	await tick();
	expect(
		await screen.findByText("Could not import example_3.nc."),
	).toBeInTheDocument();

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(await screen.findByRole("button", { name: "Show details" }));

	// Assert
	const detail = within(
		await screen.findByRole("dialog", {
			name: "Could not import example_3.nc",
		}),
	);
	expect(
		detail.getByRole("button", { name: "Technical detail" }),
	).toBeInTheDocument();
});

test("a failed import's toast opens the same detail with Show details", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, {
		...refusedContent([REFUSED_LINK_BUS]),
		warnings: [SKIPPED_ROW],
	});
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await submitImport(dialog);
	await within(dialog).findByRole("button", { name: /Importing…/ });
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Continue in background" }),
	);
	await tick();
	expect(
		await screen.findByText("Could not import example_3.nc."),
	).toBeInTheDocument();

	// Act
	// Not userEvent: its pointerdown reaches Sonner's toast, which calls
	// setPointerCapture, and jsdom has none.
	fireEvent.click(await screen.findByRole("button", { name: "Show details" }));

	// Assert
	const detail = within(
		await screen.findByRole("dialog", {
			name: "Could not import example_3.nc",
		}),
	);
	expect(
		detail.getByText(`Link 'l0' bus0: ${REFUSED_LINK_BUS.message}`),
	).toBeInTheDocument();
	expect(detail.getByRole("button", { name: "1 warning" })).toBeInTheDocument();
});

test("a failed import with no problems keeps the toast's own action", async () => {
	// Arrange
	pollEveryTick();
	arrangeImport(QUEUED, UNREADABLE);
	const dialog = await openLoadDialog();
	await chooseFile(dialog);
	await submitImport(dialog);
	await within(dialog).findByRole("button", { name: /Importing…/ });
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Continue in background" }),
	);

	// Act
	await tick();

	// Assert
	expect(
		await screen.findByText("Could not import example_3.nc."),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Show details" }),
	).not.toBeInTheDocument();
});
