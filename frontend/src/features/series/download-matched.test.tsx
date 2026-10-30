import { HttpResponse } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { NetworkSeriesWrite } from "#/sdk/generated/model/networkSeriesWrite";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getListNetworksMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkComponentTypeMockHandler,
	getListFrameworkComponentTypesMockHandler,
} from "#/sdk/generated/registry/registry.msw";
import { captureDownloads } from "#/test/download";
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
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import {
	answerUnchanged,
	capturePatches,
	LABELS,
	seriesRefs,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";
import { PART_VALUES } from "./series-read";

const downloads = captureDownloads();

const PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series";

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("carrier", { display_name: "Carrier", value_type: "string" }),
		field("p_max_pu", {
			display_name: "P Max Pu",
			unit: "per unit",
			default: 1,
			series_support: "optional",
		}),
	],
});

const NAMES = Array.from(
	{ length: 20 },
	(_, index) => `G${String(index + 1).padStart(2, "0")}`,
);
const carrierOf = (name: string) =>
	Number(name.slice(1)) % 2 === 0 ? "wind" : "solar";
const WITHOUT = new Set(["G04"]);
const HELD: Record<string, ExtendedFloat[]> = Object.fromEntries(
	NAMES.filter((name) => !WITHOUT.has(name)).map((name, index) => [
		name,
		[index, index + 0.5, index === 3 ? "NaN" : index + 0.25],
	]),
);

function arrangeSet(lengthOf: (name: string) => number = () => LABELS.length) {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-7",
		timesteps: LABELS,
		component_counts: { generators: NAMES.length },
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
				NAMES.map((name) =>
					component("Generator", name, { carrier: carrierOf(name) }),
				),
			),
		),
		getGetNetworkSeriesIndexMockHandler({
			version_id: "v-7",
			series: {
				generators: {
					p_max_pu: Object.fromEntries(
						Object.keys(HELD).map((name) => [name, lengthOf(name)]),
					),
				},
			},
		}),
	);
	return serveTypeSeries(HELD);
}

async function renderSet(filter?: Record<string, string[]>) {
	const search = `?attribute=p_max_pu${
		filter === undefined
			? ""
			: `&filter=${encodeURIComponent(JSON.stringify(filter))}`
	}`;
	await renderWithRouter({ initialLocation: `${PAGE}${search}` });
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });
}

const WIND = NAMES.filter((name) => carrierOf(name) === "wind");

test("Download CSV writes every matched generator's series, not only the page's, read whole in one request", async () => {
	// Arrange
	const reads = arrangeSet();
	await renderSet({ carrier: ["wind"] });
	const button = await screen.findByRole("button", {
		name: "Download CSV of the 10 matched",
	});
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	reads.length = 0;

	// Act
	await userEvent.click(button);
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	const holders = WIND.filter((name) => !WITHOUT.has(name));
	expect(reads).toEqual([
		{ offset: null, limit: null, version: null, components: holders },
	]);
	expect(downloads[0]?.fileName).toBe("generators-p_max_pu.csv");
	const lines = ((await downloads[0]?.text) ?? "").split("\r\n");
	expect(lines).toEqual([
		`timestep,${holders.map((name) => `${name} [per unit]`).join(",")}`,
		...LABELS.map((label, step) =>
			[label, ...holders.map((name) => String(HELD[name]?.[step]))].join(","),
		),
	]);
});

test("a matched set past one part's values is read in parts of whole series, the later at the first's version", async () => {
	// Arrange
	const reads = arrangeSet(() => PART_VALUES / 5);
	await renderSet({ carrier: ["wind"] });
	const button = await screen.findByRole("button", {
		name: "Download CSV of the 10 matched",
	});
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	reads.length = 0;

	// Act
	await userEvent.click(button);
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	const holders = WIND.filter((name) => !WITHOUT.has(name));
	expect(reads).toEqual([
		{
			offset: null,
			limit: null,
			version: null,
			components: holders.slice(0, 5),
		},
		{
			offset: null,
			limit: null,
			version: "v-7",
			components: holders.slice(5),
		},
	]);
});

test("a downloaded file imported through Import a sheet matches every column, writes the same values back, reading no series to plan, and reports every column unchanged", async () => {
	// Arrange
	const reads = arrangeSet();
	const patches = capturePatches(answerUnchanged());
	await renderSet();
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Download CSV of the 20 matched",
		}),
	);
	await waitFor(() => expect(downloads).toHaveLength(1));
	const text = (await downloads[0]?.text) ?? "";
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	reads.length = 0;

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Import a sheet" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	await userEvent.upload(
		dialog.getByLabelText("File", { selector: "input" }),
		new File([text], "generators-p_max_pu.csv", { type: "text/csv" }),
	);
	const columns = within(await dialog.findByRole("list", { name: "Columns" }));

	// Assert
	expect(columns.getAllByText("Replaces its series")).toHaveLength(19);
	expect(columns.queryByText("New series")).not.toBeInTheDocument();
	expect(dialog.getByText("19 replaced")).toBeInTheDocument();
	expect(reads).toEqual([]);
	await userEvent.click(
		dialog.getByRole("button", { name: "Import 19 series" }),
	);
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({ generators: { p_max_pu: HELD } });
	expect(
		await screen.findByText("Nothing changed: 19 unchanged."),
	).toBeInTheDocument();
});

test("an import the server finds unchanged but answers at a newer version refreshes the series the page holds", async () => {
	// Arrange
	const reads = arrangeSet();
	capturePatches(answerUnchanged("v-9"));
	await renderSet();
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Download CSV of the 20 matched",
		}),
	);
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
		dialog.getByRole("button", { name: "Import 19 series" }),
	);

	// Assert
	expect(
		await screen.findByText("Nothing changed: 19 unchanged."),
	).toBeInTheDocument();
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
});

test("a downloaded file with one column edited, imported back, names that column replaced and the rest unchanged", async () => {
	// Arrange
	arrangeSet();
	const patches = capturePatches((patch) => {
		const named = seriesRefs(patch.body);
		return HttpResponse.json<NetworkSeriesWrite>({
			version_id: "v-8",
			version_number: 8,
			title: "Import p_max_pu for 19 generators",
			created_at: "2026-10-11T09:00:00Z",
			created: true,
			changed: named.filter(({ component }) => component === "G01"),
			unchanged: named.filter(({ component }) => component !== "G01"),
		});
	});
	await renderSet();
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Download CSV of the 20 matched",
		}),
	);
	await waitFor(() => expect(downloads).toHaveLength(1));
	const [header, first, ...rest] = ((await downloads[0]?.text) ?? "").split(
		"\r\n",
	);
	const cells = (first ?? "").split(",");
	cells[1] = "0.75";
	const text = [header, cells.join(","), ...rest].join("\r\n");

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
		dialog.getByRole("button", { name: "Import 19 series" }),
	);

	// Assert
	expect(
		await screen.findByText("Imported p_max_pu: 1 replaced, 18 unchanged."),
	).toBeInTheDocument();
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { ...HELD, G01: [0.75, 0.5, 0.25] } },
	});
});

test("a matched set past ten million values is refused with its count before any series is read", async () => {
	// Arrange
	const reads = arrangeSet(() => 600_000);
	await renderSet();
	const button = await screen.findByRole("button", {
		name: "Download CSV of the 20 matched",
	});
	await waitFor(() => expect(reads.length).toBeGreaterThan(0));
	reads.length = 0;

	// Act
	await userEvent.click(button);

	// Assert
	expect(
		await screen.findByText(
			"The 19 series hold 11,400,000 values, over the limit of 10,000,000. Filter to fewer.",
		),
	).toBeInTheDocument();
	expect(reads).toEqual([]);
	expect(downloads).toEqual([]);
});

async function typeInto(row: number, name: string, text: string) {
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell(String(row), name)),
	);
	const input = await screen.findByRole("textbox", {
		name: `${name} at ${LABELS[row]}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

test("Download CSV writes the draft's edited cells over the saved values, and a series the draft adds as a column", async () => {
	// Arrange
	arrangeSet();
	await renderSet();
	await typeInto(0, "G01", "9");
	await typeInto(1, "G04", "7");
	const button = await screen.findByRole("button", {
		name: "Download CSV of the 20 matched",
	});

	// Act
	await userEvent.click(button);
	await waitFor(() => expect(downloads).toHaveLength(1));

	// Assert
	const lines = ((await downloads[0]?.text) ?? "").split("\r\n");
	const header = lines[0]?.split(",") ?? [];
	const column = (name: string) =>
		lines
			.slice(1)
			.map((line) => line.split(",")[header.indexOf(`${name} [per unit]`)]);
	expect(column("G01")).toEqual(["9", "0.5", "0.25"]);
	expect(column("G04")).toEqual(["", "7", ""]);
	expect(column("G02")).toEqual(["1", "1.5", "1.25"]);
});
