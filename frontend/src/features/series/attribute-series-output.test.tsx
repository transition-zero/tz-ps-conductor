import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { NetworkSeries } from "@tz-ps-conductor/sdk/generated/model/networkSeries";
import type { NetworkSeriesIndex } from "@tz-ps-conductor/sdk/generated/model/networkSeriesIndex";
import type { SeriesCsvSelection } from "@tz-ps-conductor/sdk/generated/model/seriesCsvSelection";
import {
	getGetNetworkMockHandler,
	getGetNetworkResultsMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkVersionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	forgetLoadedDrafts,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
import {
	component,
	componentPage,
	componentTypeDescription,
	field,
	network,
	version,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { arrangeSeries, LABELS, serveTypeSeries } from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";

const SET =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series";

const OUTPUT = `${SET}?attribute=p&version=v-10`;

const RUN = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";

const downloads = captureDownloads();

async function cell(row: number, component: string) {
	return screen.findByTestId(gridTestId.cell(String(row), component));
}

async function renderOutput(initialLocation = OUTPUT) {
	const rendered = await renderWithRouter({ initialLocation });
	await screen.findByRole("heading", { level: 1, name: "p" });
	return rendered;
}

// v-10 is a solve's output version; the network has moved on to v-11, which no solve
// wrote, so an output read of it answers 409. An output is never in the series reads
// nor read from the results, so one there fails the test.
function arrangeSolvedVersion({
	current = "v-11",
	held = { "ES1-solar": 3, "ES1-ccgt": 3 } as Record<string, number>,
}: {
	current?: string;
	held?: Record<string, number>;
} = {}) {
	arrangeSeries({ version: current });
	const reads = {
		results: [] as (string | null)[],
		components: [] as (string | null)[],
		series: 0,
		index: [] as (string | null)[],
		pages: [] as { version: string | null; components: string[] }[],
		csv: [] as SeriesCsvSelection[],
	};
	const solved = (version: string | null) => version === "v-10";
	const notSolved = () =>
		problemResponse(
			409,
			"network-not-solved",
			"Version v-11 of iberia-base holds no solve's results.",
		);
	const outputs: Record<string, number[]> = {
		"ES1-solar": [10, 20, 30],
		"ES1-ccgt": [1, 2, 3],
	};
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			network("Iberia 2035", "iberia-base", {
				version_id: new URL(request.url).searchParams.get("version") ?? current,
				timesteps: LABELS,
				component_counts: { generators: 3 },
				results_run_id:
					(new URL(request.url).searchParams.get("version") ?? current) ===
					"v-10"
						? RUN
						: null,
			}),
		),
		getGetNetworkSeriesIndexMockHandler(({ request }) => ({
			version_id: new URL(request.url).searchParams.get("version") ?? current,
			series: { generators: { p_max_pu: { "ES1-solar": 3 } } },
		})),
		getListComponentsMockHandler(({ request }) => {
			reads.components.push(new URL(request.url).searchParams.get("version"));
			return componentPage([
				component("Generator", "ES1-solar", { bus: "ES1", p_nom: 4200 }),
				component("Generator", "ES1-ccgt", { bus: "ES1", p_set: 300 }),
				component("Generator", "ES1-wind", { bus: "ES1" }),
			]);
		}),
		getGetNetworkResultsMockHandler(({ request }) => {
			reads.results.push(new URL(request.url).searchParams.get("version"));
			return {
				version_id: "v-10",
				authoring_run_id: RUN,
				objective: 1,
				snapshots: LABELS,
				outputs: { generators: { p: { "ES1-solar": [-1, -1, -1] } } },
			};
		}),
		http.get(
			"*/projects/:project/networks/:name/results/series\\:index",
			({ request }) => {
				const version = new URL(request.url).searchParams.get("version");
				reads.index.push(version);
				return solved(version)
					? HttpResponse.json<NetworkSeriesIndex>({
							version_id: "v-10",
							series: { generators: { p: held } },
						})
					: notSolved();
			},
		),
		http.get(
			"*/projects/:project/networks/:name/results/series",
			({ request }) => {
				const query = new URL(request.url).searchParams;
				const version = query.get("version");
				const names = query.getAll("component");
				reads.pages.push({ version, components: names });
				return solved(version)
					? HttpResponse.json<NetworkSeries>({
							version_id: "v-10",
							timesteps: LABELS,
							series: {
								generators: {
									p: Object.fromEntries(
										Object.entries(outputs).filter(([name]) =>
											names.includes(name),
										),
									),
								},
							},
						})
					: notSolved();
			},
		),
		http.post(
			"*/projects/:project/networks/:name/results/series\\:csv",
			async ({ request }) => {
				const body = (await request.json()) as SeriesCsvSelection;
				reads.csv.push(body);
				return solved(body.version)
					? new HttpResponse(SERVER_CSV, {
							headers: { "Content-Type": "text/csv" },
						})
					: notSolved();
			},
		),
		getGetNetworkVersionMockHandler(
			version(10, "Results of run 3f2a91c4", {
				version_id: "v-10",
				authoring_run_id: RUN,
			}),
		),
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			if (new URL(request.url).searchParams.get("attribute") !== "p") {
				return undefined;
			}
			reads.series += 1;
			return HttpResponse.json({
				version_id: "v-10",
				timesteps: [],
				series: {},
			});
		}),
	);
	return reads;
}

const SERVER_CSV = [
	"timestep,ES1-solar [MW],ES1-ccgt [MW]",
	"2030-01-01T00:00,10,1",
].join("\r\n");

test("an output opens in the set view with its holders' page read from the server at its version, names the run, and offers no editing control", async () => {
	// Arrange
	const reads = arrangeSolvedVersion();

	// Act
	await renderOutput();

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
	expect(await cell(2, "ES1-ccgt")).toHaveTextContent("3");
	expect(await cell(0, "ES1-wind")).toHaveTextContent("");
	expect(screen.getByText("Read-only")).toBeInTheDocument();
	expect(await screen.findByText(/^Output of run/)).toHaveTextContent(
		"Output of run 3f2a91c4, version 10",
	);
	expect(screen.getByRole("button", { name: /^Download CSV/ })).toBeEnabled();
	for (const name of [
		"Paste",
		"Fill down",
		"Set selected cells",
		"Undo",
		"Import a sheet",
		/^Add series for p of/,
	]) {
		expect(screen.queryByRole("button", { name })).toBeNull();
	}
	expect(screen.getByRole("button", { name: "Copy all" })).toBeInTheDocument();
	expect(reads.results).toEqual([]);
	expect(reads.pages).toEqual([
		{ version: "v-10", components: ["ES1-solar", "ES1-ccgt"] },
	]);
	expect(new Set(reads.components)).toEqual(new Set(["v-10"]));
	expect(reads.series).toBe(0);
	await userEvent.dblClick(await cell(1, "ES1-solar"));
	expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
	await userEvent.keyboard("7");
	expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
});

test("an output's holder counts are the output index's, and only its holders are read", async () => {
	// Arrange
	const reads = arrangeSolvedVersion({ held: { "ES1-ccgt": 3 } });

	// Act
	await renderOutput();

	// Assert
	expect(await cell(2, "ES1-ccgt")).toHaveTextContent("3");
	expect(screen.getByText(/1 holds a series$/)).toBeInTheDocument();
	expect(screen.getByRole("combobox", { name: "Attribute" })).toHaveTextContent(
		"p · 1 series",
	);
	expect(await cell(1, "ES1-solar")).toHaveTextContent("");
	expect(reads.index).toEqual(["v-10"]);
	expect(reads.pages).toEqual([{ version: "v-10", components: ["ES1-ccgt"] }]);
});

test("an output with no version in the address is read at the version the page shows, as is its download", async () => {
	// Arrange
	const reads = arrangeSolvedVersion({ current: "v-10" });
	await renderOutput(`${SET}?attribute=p`);
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Download CSV of the 3 matched" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(new Set(reads.index)).toEqual(new Set(["v-10"]));
	expect(new Set(reads.pages.map((read) => read.version))).toEqual(
		new Set(["v-10"]),
	);
	expect(reads.csv.map((body) => body.version)).toEqual(["v-10"]);
	expect(reads.results).toEqual([]);
});

test("an output of a version no solve wrote says so, rather than reading an older solve", async () => {
	// Arrange
	const reads = arrangeSolvedVersion();

	// Act
	await renderOutput(`${SET}?attribute=p`);

	// Assert
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Version v-11 of iberia-base holds no solve's results.",
	);
	expect(new Set(reads.index)).toEqual(new Set(["v-11"]));
	expect(reads.results).toEqual([]);
});

test("an output's right-click menu offers Copy and no Paste", async () => {
	// Arrange
	arrangeSolvedVersion();
	const user = userEvent.setup();
	await renderOutput();

	// Act
	await user.pointer({
		keys: "[MouseRight]",
		target: await cell(0, "ES1-solar"),
	});

	// Assert
	const menu = within(await screen.findByRole("menu"));
	expect(
		menu.getByRole("menuitem", { name: /^Copy(⌘|Ctrl\+)C$/ }),
	).toBeInTheDocument();
	expect(menu.queryByRole("menuitem", { name: /^Paste/ })).toBeNull();
});

test("a paste into an output does nothing, and leaves no series draft behind", async () => {
	// Arrange
	arrangeSolvedVersion();
	const { unmount } = await renderOutput();

	// Act
	await userEvent.click(await cell(0, "ES1-solar"));
	await userEvent.paste("99\n98");

	// Assert
	expect(await cell(0, "ES1-solar")).toHaveTextContent("10");
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
	expect(screen.queryByText(/edited/)).toBeNull();
	expect(screen.queryByRole("region", { name: "Draft" })).toBeNull();
	unmount();
	forgetLoadedDrafts();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderWithRouter({
		initialLocation: `${SET}?attribute=p_max_pu`,
	});
	await cell(0, "ES1-solar");
	expect(screen.queryByRole("region", { name: "Draft" })).toBeNull();
});

test("Without a series narrows an output to the generators its output index leaves out", async () => {
	// Arrange
	arrangeSolvedVersion();

	// Act
	await renderOutput(`${OUTPUT}&series=without`);

	// Assert
	expect(await cell(0, "ES1-wind")).toBeInTheDocument();
	expect(
		screen.queryByTestId(gridTestId.cell("0", "ES1-solar")),
	).not.toBeInTheDocument();
	expect(screen.getByText("1 of 3 generators matches")).toBeInTheDocument();
});

test("Download CSV on an output saves the server's file of the matched generators at the shown version", async () => {
	// Arrange
	const reads = arrangeSolvedVersion();
	await renderOutput();
	await cell(0, "ES1-solar");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Download CSV of the 3 matched" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("generators-p.csv");
	expect(await downloads[0]?.text).toBe(SERVER_CSV);
	expect(reads.csv).toEqual([
		{
			type: "generators",
			attribute: "p",
			components: ["ES1-solar", "ES1-ccgt", "ES1-wind"],
			version: "v-10",
		},
	]);
	expect(reads.results).toEqual([]);
	expect(reads.series).toBe(0);
});

test("Download CSV on an output has no browser cap on its values", async () => {
	// Arrange
	const reads = arrangeSolvedVersion({
		held: { "ES1-solar": 6_000_000, "ES1-ccgt": 6_000_000 },
	});
	await renderOutput();
	await cell(0, "ES1-solar");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Download CSV of the 3 matched" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(reads.csv).toHaveLength(1);
});

test("the old series grid URL of an output lands on the set view with the attribute and version kept", async () => {
	// Arrange
	arrangeSolvedVersion();

	// Act
	const { router } = await renderOutput(`${SET}/p?version=v-10`);

	// Assert
	expect(decodeURI(router.state.location.pathname)).toBe(
		"/projects/Iberia 2035/networks/iberia-base/components/generators/series",
	);
	expect(router.state.matches.at(-1)?.search).toEqual({
		attribute: "p",
		version: "v-10",
	});
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
});

test("a read-only grid does not raise the draft's bad cells, whichever read-only case it is", async () => {
	// Arrange
	arrangeSolvedVersion();
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-11",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "abc" } } } },
	});

	// Act
	await renderOutput();
	await cell(0, "ES1-solar");

	// Assert
	expect(screen.queryByRole("alert")).toBeNull();
	expect(screen.queryByText(/are not numbers|is not a number/)).toBeNull();
});

test("an older version of an input series is read-only, pinned to that version", async () => {
	// Arrange
	const reads = arrangeSolvedVersion();
	server.use(
		getGetNetworkResultsMockHandler(() => {
			throw new Error("an input is not read from the results");
		}),
	);
	const series = serveTypeSeries(
		{ "ES1-solar": [0.1, 0.2, 0.3] },
		LABELS,
		"v-10",
	);

	// Act
	await renderWithRouter({
		initialLocation: `${SET}?attribute=p_max_pu&version=v-10`,
	});
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2");
	expect(screen.getByText("Read-only")).toBeInTheDocument();
	for (const name of [
		"Fill down",
		"Set selected cells",
		"Undo",
		"Import a sheet",
	]) {
		expect(screen.queryByRole("button", { name })).toBeNull();
	}
	expect(screen.queryByRole("region", { name: "Draft" })).toBeNull();
	expect(new Set(reads.components)).toEqual(new Set(["v-10"]));
	expect(new Set(series.map((read) => read.version))).toEqual(
		new Set(["v-10"]),
	);
	await userEvent.dblClick(await cell(1, "ES1-solar"));
	expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
});

test("Download CSV on an output sends results_downloaded with the table and no name", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeSolvedVersion();
	await renderOutput();
	await cell(0, "ES1-solar");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Download CSV of the 3 matched" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(
		track.mock.calls.filter(([event]) => event === "results_downloaded"),
	).toEqual([["results_downloaded", { table: "generators.p" }]]);
});

test("a solved version's attribute list ends with its output series, and choosing one opens it read-only", async () => {
	// Arrange
	arrangeSolvedVersion({ current: "v-10" });
	await renderWithRouter({ initialLocation: `${SET}?attribute=p_max_pu` });
	await cell(0, "ES1-solar");

	// Act
	await userEvent.click(screen.getByRole("combobox", { name: "Attribute" }));
	const options = (await screen.findAllByRole("option")).map(
		(option) => option.textContent,
	);
	await userEvent.click(screen.getByRole("option", { name: "p · output" }));

	// Assert
	expect(options).toEqual([
		"p_max_pu · 1 series",
		"p_set · none",
		"p · output",
	]);
	expect(
		await screen.findByRole("heading", { level: 1, name: "p" }),
	).toBeInTheDocument();
	expect(screen.getByText("Read-only")).toBeInTheDocument();
});

test("an unsolved version's attribute list holds no output series", async () => {
	// Arrange
	arrangeSolvedVersion({ current: "v-11" });
	await renderWithRouter({ initialLocation: `${SET}?attribute=p_max_pu` });
	await cell(0, "ES1-solar");

	// Act
	await userEvent.click(screen.getByRole("combobox", { name: "Attribute" }));

	// Assert
	expect(
		(await screen.findAllByRole("option")).map((option) => option.textContent),
	).toEqual(["p_max_pu · 1 series", "p_set · none"]);
});

test("a solved type whose only series attributes are outputs opens on the first output", async () => {
	// Arrange
	arrangeSolvedVersion({ current: "v-10" });
	server.use(
		getGetFrameworkComponentTypeMockHandler(
			componentTypeDescription("Generator", "generators", {
				fields: [
					field("bus", { value_type: "string", required: true }),
					field("p", {
						unit: "MW",
						is_output: true,
						series_support: "optional",
					}),
				],
			}),
		),
	);

	// Act
	await renderWithRouter({ initialLocation: SET });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "p" }),
	).toBeInTheDocument();
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
	expect(screen.getByText("Read-only")).toBeInTheDocument();
	expect(screen.queryByText(/has no attribute that takes a series/)).toBeNull();
});
