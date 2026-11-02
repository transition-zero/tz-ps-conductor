import { HttpResponse, http } from "msw";
import { describe, expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { getListComponentsMockHandler } from "#/sdk/generated/components/components.msw";
import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import {
	getGetNetworkMockHandler,
	getGetNetworkResultsMockHandler,
	getGetNetworkVersionMockHandler,
} from "#/sdk/generated/networks/networks.msw";
import { captureDownloads } from "#/test/download";
import { component, componentPage, network, version } from "#/test/fixtures";
import {
	abortIndexedDbCommits,
	refusedIndexedDbWrites,
	refuseIndexedDbWrites,
} from "#/test/indexed-db";
import { problemResponse } from "#/test/problem";
import {
	act,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import {
	answerUnchanged,
	arrangeSeries,
	capturePatches,
	LABELS,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";
import {
	forgetLoadedSeriesDrafts,
	writeSeriesDraft,
} from "./series-draft-store";

const PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series?attribute=p_max_pu";

const BOTH_HELD = {
	series: { generators: { p_max_pu: { "ES1-solar": 3, "ES1-ccgt": 3 } } },
};

const downloads = captureDownloads();

async function renderPage() {
	const rendered = await renderWithRouter({ initialLocation: PAGE });
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });
	return rendered;
}

async function cell(row: number, component: string) {
	return screen.findByTestId(gridTestId.cell(String(row), component));
}

async function editCell(row: number, component: string, text: string) {
	await userEvent.dblClick(await cell(row, component));
	const input = await screen.findByRole("textbox", {
		name: `${component} at ${["2030-01-01T00:00", "2030-01-01T01:00", "2030-01-01T02:00"][row]}`,
	});
	await userEvent.clear(input);
	await userEvent.type(input, `${text}{Enter}`);
}

function rangeUndo() {
	return within(screen.getByRole("toolbar", { name: "Range tools" })).getByRole(
		"button",
		{ name: "Undo" },
	);
}

function draftBar() {
	return screen.findByRole("region", { name: "Series draft" });
}

async function openSave() {
	await userEvent.click(
		within(await draftBar()).getByRole("button", { name: "Save as version…" }),
	);
	return within(await screen.findByRole("dialog", { name: /^Save / }));
}

test("the grid shows a column per generator by timestep, with the fallback where none is held", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });

	// Act
	await renderPage();

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2");
	expect(await cell(1, "ES1-ccgt")).toHaveTextContent("1");
	expect(
		screen.getByTestId(gridTestId.cell("2", "timestep")),
	).toHaveTextContent("2030-01-01T02:00");
	expect(
		await within(
			screen.getByTestId(gridTestId.headerCell("ES1-ccgt")),
		).findByText("ES1 · 1, no series"),
	).toBeInTheDocument();
});

test("the page's heading names the attribute, and its subtitle the unit and the timesteps", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: "p_max_pu" }),
	).toBeInTheDocument();
	expect(screen.getByText("per unit · 3 timesteps")).toBeInTheDocument();
});

test("an edit is kept in the series draft and survives a reload", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const { unmount } = await renderPage();

	// Act
	await editCell(1, "ES1-solar", "0.5");
	expect(await screen.findByText("1 cell edited")).toBeInTheDocument();
	unmount();
	forgetLoadedSeriesDrafts();
	await renderPage();

	// Assert
	await waitFor(async () =>
		expect(await cell(1, "ES1-solar")).toHaveTextContent("0.5"),
	);
	expect(screen.getByText("1 cell edited")).toBeInTheDocument();
	expect(await draftBar()).toHaveTextContent(
		"1 series changedGenerator p_max_pu ×1",
	);
});

test("when the browser refuses to store the draft, a warning says once that a reload loses the edits", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	refuseIndexedDbWrites();
	await renderPage();

	// Act
	await editCell(1, "ES1-solar", "0.5");
	await editCell(2, "ES1-solar", "0.6");
	await waitFor(() => expect(refusedIndexedDbWrites()).toBe(2));

	// Assert
	expect(
		await screen.findByText("This browser would not store your edits."),
	).toBeInTheDocument();
	expect(
		screen.getAllByText(
			"They are kept in this tab only and will be lost if the page reloads. Save them soon.",
		),
	).toHaveLength(1);
	expect(screen.getByText("2 cells edited")).toBeInTheDocument();
});

test("when the browser aborts the write at commit, the warning says a reload loses the edits", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	abortIndexedDbCommits();
	await renderPage();

	// Act
	await editCell(1, "ES1-solar", "0.5");
	await waitFor(() => expect(refusedIndexedDbWrites()).toBe(1));

	// Assert
	expect(
		await screen.findByText("This browser would not store your edits."),
	).toBeInTheDocument();
});

test("Save writes one PATCH with If-Match, each edited series in full, and a title", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	await renderPage();
	await editCell(1, "ES1-solar", "0.5");
	await editCell(2, "ES1-ccgt", "inf");

	// Act
	const dialog = await openSave();
	await waitFor(() =>
		expect(dialog.getByLabelText("Version title")).toHaveValue(
			"Edit p_max_pu for 2 generators",
		),
	);
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toEqual({
		ifMatch: '"v-7"',
		title: "Edit p_max_pu for 2 generators",
		description: "Edited p_max_pu of ES1-solar and ES1-ccgt in the grid.",
		body: {
			generators: {
				p_max_pu: {
					"ES1-solar": [0.1, 0.5, 0.3],
					"ES1-ccgt": [1, 1, "Infinity"],
				},
			},
		},
	});
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Series draft" }),
		).not.toBeInTheDocument(),
	);
});

test("a draft the server finds holds its values already saves no version and says Nothing changed", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches(answerUnchanged());
	await renderPage();
	await editCell(1, "ES1-solar", "0.5");

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeInTheDocument();
	expect(patches).toHaveLength(1);
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Series draft" }),
		).not.toBeInTheDocument(),
	);
});

test("an invalid cell is marked and keeps Save off", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();

	// Act
	await editCell(1, "ES1-solar", "abc");

	// Assert
	expect(
		await within(await cell(1, "ES1-solar")).findByText("abc"),
	).toHaveAttribute("aria-invalid", "true");
	expect(
		within(await draftBar()).getByRole("button", { name: "Save as version…" }),
	).toBeDisabled();
});

test("a stale save keeps the changes on the newer version and saves against it", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	let current = "v-7";
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: current,
					timesteps: [
						"2030-01-01T00:00",
						"2030-01-01T01:00",
						"2030-01-01T02:00",
					],
					component_counts: { generators: 2 },
				}),
			),
		),
	);
	let refuse = true;
	const patches = capturePatches(() => {
		if (!refuse) {
			return undefined;
		}
		refuse = false;
		current = "v-8";
		serveTypeSeries({ "ES1-solar": [0.4, 0.2, 0.6] }, LABELS, "v-8");
		return problemResponse(412, "precondition-failed", "stale");
	});
	await renderPage();
	await editCell(1, "ES1-solar", "0.5");

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);
	await userEvent.click(await dialog.findByRole("button", { name: "Reload" }));
	const bar = await draftBar();
	await userEvent.click(
		await within(bar).findByRole("button", { name: "Keep my changes" }),
	);
	const again = await openSave();
	await userEvent.click(
		again.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(2));
	expect(patches.map((patch) => patch.ifMatch)).toEqual(['"v-7"', '"v-8"']);
	expect(patches[1]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.4, 0.5, 0.6] } },
	});
});

function serveNetworkAt(version: () => string) {
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: version(),
					timesteps: LABELS,
					component_counts: { generators: 2 },
				}),
			),
		),
	);
}

// Answers `GET …/series` for the generators' p_set with the values held at the
// version `version` names.
function servePSetAt(
	version: () => string,
	byVersion: Record<string, Record<string, ExtendedFloat[]>>,
) {
	server.use(
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			const query = new URL(request.url).searchParams;
			if (query.get("attribute") !== "p_set") {
				return undefined;
			}
			const at = version();
			return HttpResponse.json({
				version_id: at,
				timesteps: LABELS,
				series: { generators: { p_set: byVersion[at] ?? {} } },
			});
		}),
	);
}

test("after Keep my changes, Save rebuilds each series from the newer version's values", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	let current = "v-7";
	serveNetworkAt(() => current);
	servePSetAt(() => current, {
		"v-7": { "ES1-solar": [1, 2, 3] },
		"v-8": { "ES1-solar": [4, 5, 6] },
	});
	let refuse = true;
	const patches = capturePatches(() => {
		if (!refuse) {
			return undefined;
		}
		refuse = false;
		current = "v-8";
		return problemResponse(412, "precondition-failed", "stale");
	});
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: { generators: { p_set: { "ES1-solar": { 1: "9" } } } },
	});
	await renderPage();

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);
	await userEvent.click(await dialog.findByRole("button", { name: "Reload" }));
	await userEvent.click(
		await within(await draftBar()).findByRole("button", {
			name: "Keep my changes",
		}),
	);
	const again = await openSave();
	await userEvent.click(
		again.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(2));
	expect(patches[1]).toMatchObject({
		ifMatch: '"v-8"',
		body: { generators: { p_set: { "ES1-solar": [4, 9, 6] } } },
	});
});

test("a series read at a version other than the draft's base is not saved over", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	servePSetAt(() => "v-8", { "v-8": { "ES1-solar": [4, 5, 6] } });
	const patches = capturePatches();
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: { generators: { p_set: { "ES1-solar": { 1: "9" } } } },
	});
	await renderPage();

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	expect(
		await dialog.findByText("iberia-base changed since you opened it."),
	).toBeInTheDocument();
	expect(patches).toHaveLength(0);
});

test("a draft cell past the end of the time axis is left out of the save", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: {
			generators: { p_max_pu: { "ES1-solar": { 1: "0.5", 5: "0.9" } } },
		},
	});
	await renderPage();

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.1, 0.5, 0.3] } },
	});
});

test("a time axis longer than one window is read in windows at the first's version and saved whole", async () => {
	// Arrange
	const labels = Array.from({ length: 25_001 }, (_, hour) =>
		new Date(Date.UTC(2030, 0, 1, hour)).toISOString().slice(0, 16),
	);
	const solar = labels.map((_, index) => index / 10);
	const ccgt = labels.map((_, index) => index + 1);
	arrangeSeries({ ...BOTH_HELD, timesteps: labels });
	const reads = serveTypeSeries(
		{ "ES1-solar": solar, "ES1-ccgt": ccgt },
		labels,
	);
	const patches = capturePatches();
	await renderPage();
	await screen.findByTestId(gridTestId.cell("1", "ES1-solar"), undefined, {
		timeout: 30_000,
	});

	// Act
	await editCell(1, "ES1-solar", "0.5");
	await editCell(2, "ES1-ccgt", "7");
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1), { timeout: 30_000 });
	expect(reads.slice(0, 2)).toEqual([
		{
			offset: "0",
			limit: "25000",
			version: null,
			components: ["ES1-solar", "ES1-ccgt"],
		},
		{
			offset: "25000",
			limit: "25000",
			version: "v-7",
			components: ["ES1-solar", "ES1-ccgt"],
		},
	]);
	expect(patches[0]?.body).toEqual({
		generators: {
			p_max_pu: {
				"ES1-solar": solar.map((value, index) => (index === 1 ? 0.5 : value)),
				"ES1-ccgt": ccgt.map((value, index) => (index === 2 ? 7 : value)),
			},
		},
	});
	expect(
		await screen.findByText("Saved 2 series to iberia-base."),
	).toBeInTheDocument();
}, 60_000);

test("a draft over many long-named components reads the held series in parts whose URLs stay short, all at the first's version, then saves once", async () => {
	// Arrange
	const names = Array.from(
		{ length: 200 },
		(_, index) => `ES1-gen-${index}-${"x".repeat(90)}`,
	);
	arrangeSeries();
	server.use(
		getListComponentsMockHandler(
			componentPage(
				names.map((name) => component("Generator", name, { bus: "ES1" })),
			),
		),
	);
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const reads: { names: string[]; version: string | null; url: string }[] = [];
	server.use(
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			const query = new URL(request.url).searchParams;
			if (query.get("attribute") !== "p_set") {
				return undefined;
			}
			const only = query.getAll("component");
			reads.push({
				names: only,
				version: query.get("version"),
				url: request.url,
			});
			return HttpResponse.json({
				version_id: "v-7",
				timesteps: LABELS,
				series: {
					generators: {
						p_set: Object.fromEntries(only.map((name) => [name, [1, 2, 3]])),
					},
				},
			});
		}),
	);
	const patches = capturePatches();
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: {
			generators: {
				p_set: Object.fromEntries(names.map((name) => [name, { 1: "9" }])),
			},
		},
	});
	await renderPage();

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1), { timeout: 30_000 });
	expect(reads.length).toBeGreaterThan(1);
	for (const read of reads) {
		expect(new URL(read.url).search.length).toBeLessThan(6500);
	}
	expect(reads.filter((read) => read.version === null)).toHaveLength(1);
	expect(reads.filter((read) => read.version === "v-7")).toHaveLength(
		reads.length - 1,
	);
	expect(reads.flatMap((read) => read.names).sort()).toEqual([...names].sort());
	const sent = patches[0]?.body as { generators: { p_set: object } };
	expect(Object.keys(sent.generators.p_set)).toHaveLength(200);
}, 60_000);

test("a small draft reads the held series in one request", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const reads: string[][] = [];
	server.use(
		http.get("*/projects/:project/networks/:name/series", ({ request }) => {
			const query = new URL(request.url).searchParams;
			if (query.get("attribute") !== "p_set") {
				return undefined;
			}
			reads.push(query.getAll("component"));
			return HttpResponse.json({
				version_id: "v-7",
				timesteps: LABELS,
				series: { generators: { p_set: { "ES1-solar": [1, 2, 3] } } },
			});
		}),
	);
	const patches = capturePatches();
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: { generators: { p_set: { "ES1-solar": { 1: "9" } } } },
	});
	await renderPage();

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(reads).toEqual([["ES1-solar"]]);
});

test("a draft is not stale while the network reports no version", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	server.use(
		http.get("*/projects/:project/networks/:name", () =>
			HttpResponse.json(
				network("Iberia 2035", "iberia-base", {
					version_id: undefined,
					timesteps: [
						"2030-01-01T00:00",
						"2030-01-01T01:00",
						"2030-01-01T02:00",
					],
					component_counts: { generators: 2 },
				}),
			),
		),
	);
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});

	// Act
	await renderPage();

	// Assert
	const bar = await draftBar();
	expect(within(bar).getByText("DRAFT")).toBeInTheDocument();
	expect(
		within(bar).getByRole("button", { name: "Save as version…" }),
	).toBeEnabled();
});

test("a draft for a component removed since names it and saves nothing", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const patches = capturePatches();
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-wind": { 1: "0.5" } } } },
	});
	await renderPage();

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	expect(
		await dialog.findByText("ES1-wind is no longer in iberia-base."),
	).toBeInTheDocument();
	expect(patches).toHaveLength(0);
});

test("a refusal names the column it concerns", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	capturePatches(() =>
		problemResponse(422, "invalid-uploaded-series", "refused", {
			errors: [
				{
					location: "Generator.ES1-solar.p_max_pu",
					message: "value 1 is out of range",
				},
			],
		}),
	);
	await renderPage();
	await editCell(1, "ES1-solar", "0.5");

	// Act
	const dialog = await openSave();
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);

	// Assert
	expect(
		await dialog.findByText("ES1-solar p_max_pu: value 1 is out of range"),
	).toBeInTheDocument();
});

test("a paste from Excel fills the cells from the focused one down and right", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();

	// Act
	await userEvent.click(await cell(0, "ES1-solar"));
	await userEvent.paste("0.4\t0.5\r\n0.6\tNaN\r\n");

	// Assert
	await waitFor(async () =>
		expect(await cell(1, "ES1-ccgt")).toHaveTextContent("NaN"),
	);
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.4");
	expect(await cell(0, "ES1-ccgt")).toHaveTextContent("0.5");
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.6");
	expect(await cell(2, "ES1-solar")).toHaveTextContent("0.3");
	expect(screen.getByText("4 cells edited")).toBeInTheDocument();
});

test("with the timestep filter on, a paste writes only into the rows shown, in their order", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.5, 0.2, 0.5] });
	await renderPage();
	const filter = await screen.findByRole("textbox", {
		name: "Filter timesteps…",
	});
	await userEvent.type(filter, "0.5");
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("1", "ES1-solar")),
		).not.toBeInTheDocument(),
	);

	// Act
	await userEvent.click(await cell(0, "ES1-solar"));
	await userEvent.paste("0.7\n0.8\n0.9");

	// Assert
	expect(
		await screen.findByText("1 pasted cell past the grid's edge left out."),
	).toBeInTheDocument();
	await userEvent.clear(filter);
	await waitFor(async () =>
		expect(await cell(2, "ES1-solar")).toHaveTextContent("0.8"),
	);
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.7");
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2");
	expect(screen.getByText("2 cells edited")).toBeInTheDocument();
});

type User = ReturnType<typeof userEvent.setup>;

async function select(
	user: User,
	from: [number, string],
	to: [number, string],
) {
	await user.click(await cell(...from));
	await user.keyboard("{Shift>}");
	await user.click(await cell(...to));
	await user.keyboard("{/Shift}");
}

async function texts(rows: readonly number[], components: readonly string[]) {
	return Promise.all(
		rows.map((row) =>
			Promise.all(
				components.map(async (name) => (await cell(row, name)).textContent),
			),
		),
	);
}

const BOTH = ["ES1-solar", "ES1-ccgt"];

async function fillDownFromMenu(
	user: ReturnType<typeof userEvent.setup>,
	target: HTMLElement,
) {
	await user.pointer({ keys: "[MouseRight]", target });
	const menu = within(await screen.findByRole("menu"));
	await user.click(menu.getByRole("menuitem", { name: /^Fill down/ }));
}

async function setFromMenu(
	user: ReturnType<typeof userEvent.setup>,
	target: HTMLElement,
) {
	await user.pointer({ keys: "[MouseRight]", target });
	const menu = within(await screen.findByRole("menu"));
	await user.click(menu.getByRole("menuitem", { name: "Set selected cells…" }));
}

describe("the selected range", () => {
	test("Fill down in the right-click menu copies the range's first row into the rows below it, in each selected column", async () => {
		// Arrange
		arrangeSeries(BOTH_HELD);
		serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3], "ES1-ccgt": [4, 5, 6] });
		await renderPage();
		const user = userEvent.setup();
		await select(user, [0, "ES1-solar"], [1, "ES1-ccgt"]);

		// Act
		await fillDownFromMenu(user, await cell(1, "ES1-ccgt"));

		// Assert
		expect(await screen.findByText("2 cells edited")).toBeInTheDocument();
		expect(await texts([0, 1, 2], BOTH)).toEqual([
			["0.1", "4"],
			["0.1", "4"],
			["0.3", "6"],
		]);
	});

	test.each(["Control", "Meta"])(
		"%s+D fills the range down, as Fill down does",
		async (modifier) => {
			// Arrange
			arrangeSeries(BOTH_HELD);
			serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3], "ES1-ccgt": [4, 5, 6] });
			await renderPage();
			const user = userEvent.setup();
			await select(user, [0, "ES1-solar"], [1, "ES1-ccgt"]);

			// Act
			await user.keyboard(`{${modifier}>}d{/${modifier}}`);

			// Assert
			expect(await screen.findByText("2 cells edited")).toBeInTheDocument();
			expect(await texts([0, 1, 2], BOTH)).toEqual([
				["0.1", "4"],
				["0.1", "4"],
				["0.3", "6"],
			]);
		},
	);

	test("Set selected cells… in the right-click menu writes one value into every selected cell, past the timestep column", async () => {
		// Arrange
		arrangeSeries();
		serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
		await renderPage();
		const user = userEvent.setup();
		await select(user, [1, "timestep"], [2, "ES1-ccgt"]);

		// Act
		await setFromMenu(user, await cell(2, "ES1-ccgt"));
		const box = within(
			await screen.findByRole("dialog", { name: "Set selected cells" }),
		);
		await user.type(box.getByRole("textbox", { name: "Value" }), "-inf");
		await user.click(box.getByRole("button", { name: "Set" }));

		// Assert
		expect(await screen.findByText("4 cells edited")).toBeInTheDocument();
		expect(await texts([0, 1, 2], BOTH)).toEqual([
			["0.1", "1"],
			["-Infinity", "-Infinity"],
			["-Infinity", "-Infinity"],
		]);
		expect(
			screen.getByTestId(gridTestId.cell("1", "timestep")),
		).toHaveTextContent("2030-01-01T01:00");
	});

	test("Set selected cells keeps a value that is not a number, and marks it", async () => {
		// Arrange
		arrangeSeries();
		serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
		await renderPage();
		const user = userEvent.setup();
		await select(user, [0, "ES1-solar"], [1, "ES1-solar"]);

		// Act
		await setFromMenu(user, await cell(1, "ES1-solar"));
		const box = within(
			await screen.findByRole("dialog", { name: "Set selected cells" }),
		);
		await user.type(box.getByRole("textbox", { name: "Value" }), "1,5");
		await user.click(box.getByRole("button", { name: "Set" }));

		// Assert
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"2 cells are not numbers",
		);
	});

	test.each(["Control", "Meta"])(
		"%s+Enter in a cell's editor writes the typed value into every selected cell",
		async (modifier) => {
			// Arrange
			arrangeSeries();
			serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
			await renderPage();
			const user = userEvent.setup();
			await user.click(await cell(1, "ES1-solar"));
			await user.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}{Enter}");
			const input = await screen.findByRole("textbox", {
				name: "ES1-solar at 2030-01-01T01:00",
			});
			await user.clear(input);
			await user.type(input, "0.7");

			// Act
			await user.keyboard(`{${modifier}>}{Enter}{/${modifier}}`);

			// Assert
			expect(await screen.findByText("4 cells edited")).toBeInTheDocument();
			expect(await texts([0, 1, 2], BOTH)).toEqual([
				["0.1", "1"],
				["0.7", "0.7"],
				["0.7", "0.7"],
			]);
		},
	);

	test("with no range, Control+Enter writes only the cell edited", async () => {
		// Arrange
		arrangeSeries();
		serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
		await renderPage();
		const user = userEvent.setup();
		await user.click(await cell(0, "ES1-solar"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}{ArrowDown}{Enter}");
		const input = await screen.findByRole("textbox", {
			name: "ES1-solar at 2030-01-01T01:00",
		});
		await user.clear(input);
		await user.type(input, "0.7");

		// Act
		await user.keyboard("{Control>}{Enter}{/Control}");

		// Assert
		expect(await screen.findByText("1 cell edited")).toBeInTheDocument();
		expect(await texts([0, 1, 2], ["ES1-solar"])).toEqual([
			["0.1"],
			["0.7"],
			["0.3"],
		]);
	});

	test.each(["Delete", "Backspace"])(
		"%s resets each selected cell to the value it takes without a series",
		async (key) => {
			// Arrange
			arrangeSeries(BOTH_HELD);
			serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3], "ES1-ccgt": [4, 5, 6] });
			await renderPage();
			const user = userEvent.setup();
			await select(user, [1, "ES1-solar"], [2, "ES1-ccgt"]);

			// Act
			await user.keyboard(`{${key}}`);

			// Assert
			expect(await screen.findByText("4 cells edited")).toBeInTheDocument();
			expect(await texts([0, 1, 2], BOTH)).toEqual([
				["0.1", "4"],
				["1", "1"],
				["1", "1"],
			]);
		},
	);

	test("a paste starts at the range's top-left, and a smaller block repeats across it", async () => {
		// Arrange
		arrangeSeries();
		serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
		await renderPage();
		const user = userEvent.setup();
		await select(user, [2, "ES1-ccgt"], [0, "ES1-solar"]);

		// Act
		await user.paste("7\t8");

		// Assert
		expect(await screen.findByText("6 cells edited")).toBeInTheDocument();
		expect(await texts([0, 1, 2], BOTH)).toEqual([
			["7", "8"],
			["7", "8"],
			["7", "8"],
		]);
	});

	test("a bulk edit is one draft change, and Undo restores the draft as it was", async () => {
		// Arrange
		arrangeSeries();
		serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
		await renderPage();
		await editCell(0, "ES1-ccgt", "9");
		const user = userEvent.setup();
		await select(user, [0, "ES1-solar"], [2, "ES1-ccgt"]);
		await fillDownFromMenu(user, await cell(2, "ES1-ccgt"));
		expect(await screen.findByText("5 cells edited")).toBeInTheDocument();

		// Act
		await user.click(rangeUndo());

		// Assert
		expect(await screen.findByText("1 cell edited")).toBeInTheDocument();
		expect(await texts([0, 1, 2], BOTH)).toEqual([
			["0.1", "9"],
			["0.2", "1"],
			["0.3", "1"],
		]);
	});
});

test("Undo takes back the last action", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await editCell(2, "ES1-solar", "0.9");
	await userEvent.click(await cell(0, "ES1-solar"));
	await userEvent.paste("0.4\n0.5");
	await waitFor(async () =>
		expect(await cell(1, "ES1-solar")).toHaveTextContent("0.5"),
	);

	// Act
	await userEvent.click(rangeUndo());

	// Assert
	await waitFor(async () =>
		expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2"),
	);
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.1");
	expect(await cell(2, "ES1-solar")).toHaveTextContent("0.9");
});

test("Ctrl+Z in the grid undoes the last action", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	const user = userEvent.setup();
	await user.click(await cell(0, "ES1-solar"));
	await user.paste("0.4\n0.5");
	await waitFor(async () =>
		expect(await cell(1, "ES1-solar")).toHaveTextContent("0.5"),
	);

	// Act
	await user.keyboard("{Control>}z{/Control}");

	// Assert
	await waitFor(async () =>
		expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2"),
	);
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.1");
});

test("Undo forgets the actions taken on another network", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	writeSeriesDraft("Iberia 2035", "iberia-copy", {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 0: "0.6" } } } },
	});
	const { router } = await renderPage();
	await editCell(2, "ES1-solar", "0.9");
	await waitFor(() => expect(rangeUndo()).toBeEnabled());

	// Act
	await act(() =>
		router.navigate({ href: PAGE.replace("iberia-base", "iberia-copy") }),
	);

	// Assert
	await waitFor(async () =>
		expect(await cell(0, "ES1-solar")).toHaveTextContent("0.6"),
	);
	expect(rangeUndo()).toBeDisabled();
});

async function undoButton() {
	return rangeUndo();
}

test("Undo above the grid takes back the last 20 actions, and no more", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await userEvent.click(await cell(0, "ES1-solar"));
	for (let value = 1; value <= 21; value += 1) {
		await userEvent.paste(String(value));
		await waitFor(async () =>
			expect(await cell(0, "ES1-solar")).toHaveTextContent(String(value)),
		);
	}

	// Act
	for (let step = 0; step < 20; step += 1) {
		await userEvent.click(await undoButton());
	}

	// Assert
	await waitFor(async () =>
		expect(await cell(0, "ES1-solar")).toHaveTextContent(/^1$/),
	);
	expect(await undoButton()).toBeDisabled();
});

test("the series history clears when the draft is discarded", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await editCell(2, "ES1-solar", "0.9");
	await userEvent.click(
		within(await draftBar()).getByRole("button", { name: "Discard" }),
	);
	await userEvent.click(
		await screen.findByRole("button", { name: "Discard changes" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Series draft" }),
		).not.toBeInTheDocument(),
	);

	// Act
	act(() =>
		writeSeriesDraft("Iberia 2035", "iberia-base", {
			baseVersion: "v-7",
			changes: { generators: { p_max_pu: { "ES1-solar": { 0: "0.6" } } } },
		}),
	);

	// Assert
	await waitFor(async () =>
		expect(await cell(0, "ES1-solar")).toHaveTextContent("0.6"),
	);
	expect(await undoButton()).toBeDisabled();
});

test("an invalid cell is listed above the grid, and Go to focuses it", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await editCell(2, "ES1-ccgt", "abc");
	await userEvent.click(await cell(0, "ES1-solar"));

	// Act
	const problem = await screen.findByRole("alert");
	await userEvent.click(within(problem).getByRole("button", { name: "Go to" }));

	// Assert
	expect(problem).toHaveTextContent("1 cell is not a number");
	expect(problem).toHaveTextContent("ES1-ccgt at 2030-01-01T02:00: “abc”");
	await waitFor(async () => expect(await cell(2, "ES1-ccgt")).toHaveFocus());
});

test("Go to clears the timestep filter when it hides the cell", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await editCell(2, "ES1-ccgt", "abc");
	const filter = await screen.findByRole("textbox", {
		name: "Filter timesteps…",
	});
	await userEvent.type(filter, "T00:00");
	await waitFor(() =>
		expect(
			screen.queryByTestId(gridTestId.cell("2", "ES1-ccgt")),
		).not.toBeInTheDocument(),
	);

	// Act
	const problem = await screen.findByRole("alert");
	await userEvent.click(within(problem).getByRole("button", { name: "Go to" }));

	// Assert
	expect(filter).toHaveValue("");
	await waitFor(async () => expect(await cell(2, "ES1-ccgt")).toHaveFocus());
});

const RUN = "3f2a91c4-5b6d-4e8f-9a0b-1c2d3e4f5a6b";

// v-10 is a solve's output version; the network has moved on to v-11.
function arrangeSolvedVersion() {
	arrangeSeries({ version: "v-11" });
	const reads = {
		results: [] as (string | null)[],
		components: [] as (string | null)[],
	};
	server.use(
		getGetNetworkMockHandler(({ request }) =>
			network("Iberia 2035", "iberia-base", {
				version_id: new URL(request.url).searchParams.get("version") ?? "v-11",
				timesteps: LABELS,
				component_counts: { generators: 3 },
			}),
		),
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
				outputs: {
					generators: {
						p: { "ES1-solar": [10, 20, 30], "ES1-ccgt": [1, 2, 3] },
					},
				},
			};
		}),
		getGetNetworkVersionMockHandler(
			version(10, "Results of run 3f2a91c4", {
				version_id: "v-10",
				authoring_run_id: RUN,
			}),
		),
	);
	return reads;
}

test("an output's grid at a solved version shows it for every generator, names the run, and offers no editing control", async () => {
	// Arrange
	const reads = arrangeSolvedVersion();

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators/series/p?version=v-10",
	});
	await screen.findByRole("heading", { level: 1, name: /^p/ });

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
	expect(await cell(2, "ES1-ccgt")).toHaveTextContent("3");
	expect(await cell(0, "ES1-wind")).toHaveTextContent("");
	expect(screen.getByText("Read-only")).toBeInTheDocument();
	expect(await screen.findByText(/^Output of run/)).toHaveTextContent(
		"Output of run 3f2a91c4, version 10",
	);
	for (const name of [
		"Fill down",
		"Set selected cells",
		"Undo",
		/^Upload for all/,
		"Download template",
	]) {
		expect(screen.queryByRole("button", { name })).toBeNull();
	}
	expect(new Set(reads.results)).toEqual(new Set(["v-10"]));
	expect(new Set(reads.components)).toEqual(new Set(["v-10"]));
	await userEvent.dblClick(await cell(1, "ES1-solar"));
	expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
});

test("a paste into an output's grid does nothing, and leaves no series draft behind", async () => {
	// Arrange
	arrangeSolvedVersion();
	const { unmount } = await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators/series/p?version=v-10",
	});

	// Act
	await userEvent.click(await cell(0, "ES1-solar"));
	await userEvent.paste("99\n98");

	// Assert
	expect(await cell(0, "ES1-solar")).toHaveTextContent("10");
	expect(await cell(1, "ES1-solar")).toHaveTextContent("20");
	expect(screen.queryByText(/edited/)).toBeNull();
	expect(screen.queryByRole("region", { name: "Series draft" })).toBeNull();
	unmount();
	forgetLoadedSeriesDrafts();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await cell(0, "ES1-solar");
	expect(screen.queryByRole("region", { name: "Series draft" })).toBeNull();
});

test("a read-only grid does not raise the draft's bad cells, whichever read-only case it is", async () => {
	// Arrange
	arrangeSolvedVersion();
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-11",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "abc" } } } },
	});

	// Act
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators/series/p?version=v-10",
	});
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
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators/series/p_max_pu?version=v-10",
	});
	await screen.findByRole("heading", { level: 1, name: /p_max_pu/ });

	// Assert
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2");
	expect(screen.getByText("Read-only")).toBeInTheDocument();
	for (const name of [
		"Fill down",
		"Set selected cells",
		"Undo",
		/^Upload for all/,
	]) {
		expect(screen.queryByRole("button", { name })).toBeNull();
	}
	expect(screen.queryByRole("region", { name: "Series draft" })).toBeNull();
	expect(new Set(reads.components)).toEqual(new Set(["v-10"]));
	expect(new Set(series.map((read) => read.version))).toEqual(
		new Set(["v-10"]),
	);
	await userEvent.dblClick(await cell(1, "ES1-solar"));
	expect(screen.queryByRole("textbox", { name: /^ES1-solar at/ })).toBeNull();
});

test("Download all on an output's grid writes every generator's output at that version", async () => {
	// Arrange
	arrangeSolvedVersion();
	await renderWithRouter({
		initialLocation:
			"/projects/Iberia%202035/networks/iberia-base/components/generators/series/p?version=v-10",
	});
	await cell(0, "ES1-solar");

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Download all generators" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("generators-p.csv");
	expect(await downloads[0]?.text).toBe(
		[
			"timestep,ES1-solar [MW],ES1-ccgt [MW],ES1-wind [MW]",
			"2030-01-01T00:00,10,1,",
			"2030-01-01T01:00,20,2,",
			"2030-01-01T02:00,30,3,",
		].join("\r\n"),
	);
});
