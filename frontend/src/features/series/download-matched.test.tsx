import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
import { clearDraftFromAnotherTab, storeDraft } from "#/test/draft";
import {
	component,
	componentPage,
	componentTypeDescription,
	componentTypeSummary,
	componentTypeSummaryPage,
	field,
	network,
	networkPage,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import {
	answerUnchanged,
	captureBatches,
	capturePatches,
	serveSeriesCsv,
	serveTypeSeries,
	WIDE_SERIES,
} from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const downloads = captureDownloads();

const PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("carrier", { display_name: "Carrier", value_type: "string" }),
		field("p_max_pu", {
			display_name: "P Max Pu",
			unit: WIDE_SERIES.unit,
			default: 1,
			series_support: "optional",
		}),
	],
});

const HELD = WIDE_SERIES.series;

const HOLDERS = WIDE_SERIES.components.filter(
	(name) => HELD[name] !== undefined,
);

function arrangeSet(holders: readonly string[] = HOLDERS) {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-7",
		timesteps: WIDE_SERIES.timesteps,
		component_counts: { generators: WIDE_SERIES.components.length },
	});
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(GENERATOR),
		getListComponentsMockHandler(
			componentPage(
				WIDE_SERIES.components.map((name) =>
					component("Generator", name, { carrier: "wind" }),
				),
			),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-7",
			series: {
				generators: {
					p_max_pu: Object.fromEntries(
						holders.map((name) => [name, WIDE_SERIES.timesteps.length]),
					),
				},
			},
		}),
	);
	return serveTypeSeries(HELD, WIDE_SERIES.timesteps);
}

async function renderSet() {
	await renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu`,
	});
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });
}

const matchedButton = () =>
	screen.findByRole("button", {
		name: `Download CSV of the ${WIDE_SERIES.components.length} matched`,
	});

test("Download CSV saves the file the server writes for every matched generator, at the version the board shows", async () => {
	// Arrange
	arrangeSet();
	const requests = serveSeriesCsv(() => WIDE_SERIES.csv);
	await renderSet();

	// Act
	await userEvent.click(await matchedButton());
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	expect(requests.map(({ body }) => body)).toEqual([
		{
			type: "generators",
			attribute: "p_max_pu",
			components: WIDE_SERIES.components,
			version: "v-7",
		},
	]);
	expect(downloads[0]?.fileName).toBe("generators-p_max_pu.csv");
	expect(await downloads[0]?.text).toBe(WIDE_SERIES.csv);
	expect(
		await screen.findByText("Downloaded the CSV of p_max_pu."),
	).toBeInTheDocument();
});

test("Download CSV of an input where no generator holds a series is enabled and asks for every matched generator", async () => {
	// Arrange
	arrangeSet([]);
	const requests = serveSeriesCsv(() => "timestep");
	await renderSet();

	// Act
	await userEvent.click(await matchedButton());

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(requests[0]?.body.components).toEqual(WIDE_SERIES.components);
});

test("the server's file imported through Import a sheet leaves out the empty column, matches every other, writes the same values back and reports every column unchanged", async () => {
	// Arrange
	arrangeSet();
	serveSeriesCsv(() => WIDE_SERIES.csv);
	const patches = capturePatches(answerUnchanged());
	await renderSet();
	await userEvent.click(await matchedButton());
	await waitFor(() => expect(downloads).toHaveLength(1));
	const text = (await downloads[0]?.text) ?? "";

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Import a sheet" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	await userEvent.upload(
		dialog.getByLabelText("File", { selector: "input" }),
		new File([text], "generators-p_max_pu.csv", { type: "text/csv" }),
	);
	await dialog.findByRole("list", { name: "Columns" });
	await userEvent.click(
		dialog.getByRole("button", {
			name: `Import ${HOLDERS.length} series`,
		}),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	// Through JSON, as the request carried it, so the -0 the fixture holds reads as 0.
	const held: Record<string, ExtendedFloat[]> = JSON.parse(
		JSON.stringify(HELD),
	);
	expect(patches[0]?.body).toEqual({ generators: { p_max_pu: held } });
	expect(
		await screen.findByText(`Nothing changed: ${HOLDERS.length} unchanged.`),
	).toBeInTheDocument();
});

test("an import the server finds unchanged but answers at a newer version refreshes the series the page holds", async () => {
	// Arrange
	const reads = arrangeSet();
	serveSeriesCsv(() => WIDE_SERIES.csv);
	capturePatches(answerUnchanged("v-9"));
	await renderSet();
	await userEvent.click(await matchedButton());
	await waitFor(() => expect(downloads).toHaveLength(1));
	const text = (await downloads[0]?.text) ?? "";
	await userEvent.click(screen.getByRole("button", { name: "Import a sheet" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	await userEvent.upload(
		dialog.getByLabelText("File", { selector: "input" }),
		new File([text], "generators-p_max_pu.csv", { type: "text/csv" }),
	);
	await dialog.findByRole("list", { name: "Columns" });
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	reads.length = 0;

	// Act
	await userEvent.click(
		dialog.getByRole("button", {
			name: `Import ${HOLDERS.length} series`,
		}),
	);

	// Assert
	expect(
		await screen.findByText(`Nothing changed: ${HOLDERS.length} unchanged.`),
	).toBeInTheDocument();
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
});

async function typeInto(row: number, name: string, text: string) {
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell(String(row), name)),
	);
	const input = await screen.findByRole("textbox", {
		name: `${name} at ${WIDE_SERIES.timesteps[row]}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

test("with unsaved edits, Download CSV asks to save the draft first, then downloads the file of the version the save made", async () => {
	// Arrange
	arrangeSet();
	const patches = capturePatches();
	const requests = serveSeriesCsv(() => WIDE_SERIES.csv);
	await renderSet();
	await typeInto(0, "plain", "9");

	// Act
	await userEvent.click(await matchedButton());
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Save the draft before downloading",
		}),
	);
	expect(requests).toEqual([]);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	expect(patches).toHaveLength(1);
	expect(patches[0]?.ifMatch).toBe('"v-7"');
	expect(requests.map(({ body }) => body.version)).toEqual(["v-10"]);
	expect(await downloads[0]?.text).toBe(WIDE_SERIES.csv);
});

test("the save before a download that another tab's save or discard empties stays closed after the next edit", async () => {
	// Arrange
	arrangeSet();
	await renderSet();
	await typeInto(0, "plain", "9");
	await userEvent.click(await matchedButton());
	await screen.findByRole("dialog", {
		name: "Save the draft before downloading",
	});
	clearDraftFromAnotherTab();
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);

	// Act
	await typeInto(1, "plain", "8");

	// Assert
	await waitFor(() =>
		expect(screen.getByTestId(gridTestId.cell("1", "plain"))).toHaveTextContent(
			"8",
		),
	);
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("the save before a download saves the whole draft, components and series, as one version", async () => {
	// Arrange
	arrangeSet();
	const batches = captureBatches();
	const patches = capturePatches();
	const requests = serveSeriesCsv(() => WIDE_SERIES.csv);
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "plain",
				patch: { carrier: "solar" },
				before: { carrier: "wind" },
			},
		],
		{ baseVersion: "v-7" },
	);
	await renderSet();
	await typeInto(0, "plain", "9");

	// Act
	await userEvent.click(await matchedButton());
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Save the draft before downloading",
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	expect(batches.map(({ ifMatch, form }) => ({ ifMatch, form }))).toEqual([
		{ ifMatch: '"v-7"', form: true },
	]);
	expect(patches).toEqual([]);
	expect(requests.map(({ body }) => body.version)).toEqual(["v-9"]);
});

test("the download after the save asks for the matched components under the names the save gave them, leaving out those it deleted", async () => {
	// Arrange
	arrangeSet();
	captureBatches();
	const requests = serveSeriesCsv(() => WIDE_SERIES.csv);
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "plain",
				patch: { name: "renamed" },
				before: { name: "plain" },
			},
			{
				op: "delete",
				type: "generators",
				name: "idle",
				cascade: false,
				referrers: [],
			},
		],
		{ baseVersion: "v-7" },
	);
	await renderSet();
	await typeInto(0, "+plus", "9");

	// Act
	await userEvent.click(await matchedButton());
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Save the draft before downloading",
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	expect(requests.map(({ body }) => body.components)).toEqual([
		["renamed", "=SUM(A1)", "with,comma", 'say "hi"', "+plus"],
	]);
});

test("a generator the draft adds without a series is matched, saved first and asked for at the version the save made", async () => {
	// Arrange
	arrangeSet();
	captureBatches();
	const requests = serveSeriesCsv(() => WIDE_SERIES.csv);
	storeDraft(
		[
			{
				op: "create",
				type: "generators",
				name: "new-pv",
				body: { carrier: "wind" },
			},
		],
		{ baseVersion: "v-7" },
	);
	await renderSet();

	// Act
	await userEvent.click(
		await screen.findByRole("button", {
			name: `Download CSV of the ${WIDE_SERIES.components.length + 1} matched`,
		}),
	);
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Save the draft before downloading",
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	expect(requests.map(({ body }) => body.version)).toEqual(["v-9"]);
	expect(requests[0]?.body.components).toContain("new-pv");
});

test("Go to cell on a refusal in the save before a download opens the refused component's type", async () => {
	// Arrange
	arrangeSet();
	captureBatches(() =>
		problemResponse(
			422,
			"invalid-component-attributes",
			"operations[0]: the component's attributes are not valid",
			{
				errors: [
					{ location: "operations[0].carrier", message: "Unknown carrier." },
				],
			},
		),
	);
	storeDraft(
		[
			{
				op: "update",
				type: "generators",
				name: "plain",
				patch: { carrier: "solar" },
				before: { carrier: "wind" },
			},
		],
		{ baseVersion: "v-7" },
	);
	const { router } = await renderWithRouter({
		initialLocation: `${PAGE}?attribute=p_max_pu`,
	});
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });
	await typeInto(0, "plain", "9");
	await userEvent.click(await matchedButton());
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Save the draft before downloading",
		}),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Act
	await userEvent.click(
		await dialog.findByRole("button", { name: "Go to cell" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Iberia 2035/networks/iberia-base/components/generators",
		),
	);
	expect(downloads).toEqual([]);
});

test("a 412 on the save before a download saves nothing and shows the one draft stale", async () => {
	// Arrange
	arrangeSet();
	let current = "v-7";
	server.use(
		getGetNetworkMockHandler(() =>
			network("Iberia 2035", "iberia-base", {
				version_id: current,
				timesteps: WIDE_SERIES.timesteps,
				component_counts: { generators: WIDE_SERIES.components.length },
			}),
		),
	);
	capturePatches(() => {
		current = "v-8";
		return problemResponse(412, "precondition-failed", "Changed.");
	});
	const requests = serveSeriesCsv(() => WIDE_SERIES.csv);
	await renderSet();
	await typeInto(0, "plain", "9");
	await userEvent.click(await matchedButton());
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Save the draft before downloading",
		}),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	const bar = within(await screen.findByRole("region", { name: "Draft" }));
	expect(await bar.findByText("STALE")).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(requests).toEqual([]);
});

test("a refused download shows the server's reason in a toast and saves no file", async () => {
	// Arrange
	arrangeSet();
	serveSeriesCsv(() =>
		problemResponse(
			404,
			"version-not-found",
			"network 'iberia-base' holds no version 'v-7'",
		),
	);
	await renderSet();

	// Act
	await userEvent.click(await matchedButton());

	// Assert
	expect(
		await screen.findByText("network 'iberia-base' holds no version 'v-7'"),
	).toBeInTheDocument();
	expect(downloads).toEqual([]);
});

test("Download CSV of an input sends no results_downloaded", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeSet();
	serveSeriesCsv(() => WIDE_SERIES.csv);
	await renderSet();

	// Act
	await userEvent.click(await matchedButton());
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	expect(track).not.toHaveBeenCalledWith(
		"results_downloaded",
		expect.anything(),
	);
});
