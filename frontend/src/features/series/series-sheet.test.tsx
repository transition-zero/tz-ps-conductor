import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { NetworkSeriesIndexSeries } from "#/sdk/generated/model/networkSeriesIndexSeries";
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
import { renderComponentGrid } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { server } from "#/test/server";
import { SERIES_WINDOW } from "./series-read";

const downloads = captureDownloads();

const GENERATOR = componentTypeDescription("Generator", "generators", {
	fields: [
		field("bus", { display_name: "Bus", value_type: "string", required: true }),
		field("p_nom", { display_name: "P Nom", unit: "MW", default: 0 }),
		field("p_max_pu", {
			display_name: "P Max Pu",
			description: "Maximum output per snapshot, per unit of p_nom.",
			unit: "per unit",
			default: 1,
			series_support: "optional",
		}),
		field("p_set", {
			display_name: "P Set",
			unit: "MW",
			series_support: "optional",
		}),
		field("p", {
			display_name: "P",
			unit: "MW",
			is_output: true,
			series_support: "optional",
		}),
	],
});

const GENERATORS = [
	component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
	component("Generator", "ES1-ccgt", { bus: "ES1", p_set: 300 }),
];

const LABELS = ["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00"];

function arrange({
	series = { generators: { p_max_pu: { "ES1-solar": 3 } } },
	timesteps = LABELS,
}: {
	series?: NetworkSeriesIndexSeries;
	timesteps?: string[];
} = {}) {
	const iberia = network("Iberia 2035", "iberia-base", {
		version_id: "v-7",
		timesteps,
		component_counts: { generators: GENERATORS.length },
	});
	const reads = { index: 0 };
	server.use(
		getGetNetworkMockHandler(iberia),
		getListNetworksMockHandler(networkPage([iberia])),
		getListFrameworkComponentTypesMockHandler(
			componentTypeSummaryPage([
				componentTypeSummary("Generator", "generators"),
			]),
		),
		getGetFrameworkComponentTypeMockHandler(GENERATOR),
		getListComponentsMockHandler(componentPage(GENERATORS)),
		getGetNetworkSeriesIndexMockHandler(() => {
			reads.index += 1;
			return { version_id: "v-7", series };
		}),
	);
	localStorage.setItem(
		"composer.columns.PyPSA/generators",
		JSON.stringify(["bus", "p_nom", "p_max_pu", "p_set"]),
	);
	return reads;
}

interface Read {
	offset: string | null;
	limit: string | null;
	version: string | null;
}

function serveSeries(values: ExtendedFloat[], labels: readonly string[]) {
	const reads: Read[] = [];
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			({ request }) => {
				const query = new URL(request.url).searchParams;
				reads.push({
					offset: query.get("offset"),
					limit: query.get("limit"),
					version: query.get("version"),
				});
				const offset = Number(query.get("offset") ?? 0);
				const limit = Number(query.get("limit") ?? values.length);
				return HttpResponse.json({
					version_id: "v-7",
					timesteps: labels.slice(offset, offset + limit),
					values: values.slice(offset, offset + limit),
				});
			},
		),
	);
	return reads;
}

async function openSheet(name: string) {
	await renderComponentGrid();
	const button = await within(
		await screen.findByTestId(gridTestId.cell(...cellOf(name))),
	).findByRole("button", { name });
	await userEvent.click(button);
	return within(await screen.findByRole("dialog"));
}

function cellOf(name: string): [string, string] {
	const [, attribute, row] =
		/(?:Open the|Add a) (\S+) series (?:of|for) (\S+)/.exec(name) ?? [];
	return [row ?? "", attribute ?? ""];
}

function stat(sheet: ReturnType<typeof within>, label: string) {
	return sheet.getByText(label, { selector: "dt" }).nextElementSibling;
}

test("the series chip opens a sheet with the series' statistics, read in windows at one version", async () => {
	// Arrange
	const length = SERIES_WINDOW + 3;
	const values: ExtendedFloat[] = Array.from({ length }, (_, index) =>
		index % 2 === 0 ? 0.25 : 0.75,
	);
	values[1] = "NaN";
	values[length - 1] = "Infinity";
	values[length - 2] = "-Infinity";
	values[2] = 0.05;
	values[3] = 0.95;
	const labels = Array.from({ length }, (_, index) => `t${index}`);
	arrange({
		series: { generators: { p_max_pu: { "ES1-solar": length } } },
		timesteps: labels,
	});
	const reads = serveSeries(values, labels);
	const finite = values.filter(
		(value): value is number => typeof value === "number",
	);
	const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length;

	// Act
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");

	// Assert
	expect(sheet.getByRole("heading", { name: /ES1-solar/ })).toHaveTextContent(
		"ES1-solar · p_max_pu",
	);
	expect(sheet.getByText(/Unit: per unit\./)).toBeInTheDocument();
	await waitFor(() =>
		expect(stat(sheet, "Length")).toHaveTextContent(
			new Intl.NumberFormat("en-GB").format(length),
		),
	);
	expect(stat(sheet, "Min")).toHaveTextContent("0.05");
	expect(stat(sheet, "Max")).toHaveTextContent("0.95");
	expect(stat(sheet, "Mean")).toHaveTextContent(
		new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 }).format(mean),
	);
	expect(stat(sheet, "NaN")).toHaveTextContent("1");
	expect(stat(sheet, "±Infinity")).toHaveTextContent("2");
	expect(reads).toEqual([
		{ offset: "0", limit: String(SERIES_WINDOW), version: null },
		{
			offset: String(SERIES_WINDOW),
			limit: String(SERIES_WINDOW),
			version: "v-7",
		},
	]);
});

test("an optional field with no series opens the sheet from + Series, saying none is held and what it falls back to", async () => {
	// Arrange
	arrange();

	// Act
	const sheet = await openSheet("Add a p_max_pu series for ES1-ccgt");

	// Assert
	expect(sheet.getByText("No series held.")).toBeInTheDocument();
	expect(
		sheet.getByText(/Without a series, p_max_pu falls back to/),
	).toHaveTextContent(
		"Without a series, p_max_pu falls back to 1 (the default).",
	);
	expect(
		sheet.queryByText("Length", { selector: "dt" }),
	).not.toBeInTheDocument();
	expect(
		sheet.queryByRole("button", { name: "Remove series" }),
	).not.toBeInTheDocument();
});

test("the static value a component sets is the one its series falls back to", async () => {
	// Arrange
	arrange();

	// Act
	const sheet = await openSheet("Add a p_set series for ES1-ccgt");

	// Assert
	expect(
		sheet.getByText(/Without a series, p_set falls back to/),
	).toHaveTextContent("Without a series, p_set falls back to 300.");
});

test("a field that takes no series offers no way into the sheet", async () => {
	// Arrange
	arrange();

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_max_pu"));
	expect(
		within(
			screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_max_pu")),
		).getByRole("button", { name: "Add a p_max_pu series for ES1-ccgt" }),
	).toBeInTheDocument();
	expect(
		within(screen.getByTestId(gridTestId.cell("ES1-ccgt", "bus"))).queryByRole(
			"button",
			{ name: /series/ },
		),
	).not.toBeInTheDocument();
	expect(
		within(
			screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_nom")),
		).queryByRole("button", { name: /series/ }),
	).not.toBeInTheDocument();
});

test("Download CSV saves the series under a header naming the attribute and its unit", async () => {
	// Arrange
	arrange();
	serveSeries([0.5, "NaN", 1], LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Download CSV" }));

	// Assert
	expect(downloads.map(({ fileName }) => fileName)).toEqual([
		"ES1-solar-p_max_pu.csv",
	]);
	expect(await downloads[0]?.text).toBe(
		[
			"timestep,p_max_pu [per unit]",
			"2030-01-01T00:00,0.5",
			"2030-01-01T01:00,NaN",
			"2030-01-01T02:00,1",
		].join("\r\n"),
	);
});

test("the template holds every axis label with an empty value, under the same header", async () => {
	// Arrange
	arrange();
	const sheet = await openSheet("Add a p_max_pu series for ES1-ccgt");

	// Act
	await userEvent.click(
		sheet.getByRole("button", { name: "Download template" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: /p_max_pu on ES1-ccgt/ }),
	);

	// Assert
	expect(downloads.map(({ fileName }) => fileName)).toEqual([
		"ES1-ccgt-p_max_pu-template.csv",
	]);
	expect(await downloads[0]?.text).toBe(
		[
			"timestep,p_max_pu [per unit]",
			"2030-01-01T00:00,",
			"2030-01-01T01:00,",
			"2030-01-01T02:00,",
		].join("\r\n"),
	);
});

test("Remove series asks first, then sends DELETE with If-Match and refreshes the grid's series", async () => {
	// Arrange
	const reads = arrange();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const deletes: (string | null)[] = [];
	server.use(
		http.delete(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			({ request }) => {
				deletes.push(request.headers.get("If-Match"));
				return HttpResponse.json({
					version_id: "v-8",
					version_number: 8,
					title: "remove series",
					created_at: "2026-10-11T09:00:00Z",
					parent_version_id: "v-7",
					authoring_run_id: null,
					restored_from: null,
					copied_from: null,
				});
			},
		),
	);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	const indexReads = reads.index;

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Remove series" }));
	const confirm = within(await screen.findByRole("alertdialog"));
	expect(deletes).toEqual([]);
	await userEvent.click(confirm.getByRole("button", { name: "Remove series" }));

	// Assert
	expect(
		await screen.findByText("Removed the p_max_pu series of ES1-solar."),
	).toBeInTheDocument();
	expect(deletes).toEqual(['"v-7"']);
	expect(reads.index).toBeGreaterThan(indexReads);
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
});

test("a refused removal says why and keeps the sheet open", async () => {
	// Arrange
	arrange();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	server.use(
		http.delete(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			() =>
				problemResponse(
					412,
					"precondition-failed",
					"The network changed since version v-7.",
				),
		),
	);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Remove series" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Remove series",
		}),
	);

	// Assert
	expect(
		await screen.findByText("The network changed since version v-7."),
	).toBeInTheDocument();
	expect(screen.getByRole("dialog")).toBeInTheDocument();
});
