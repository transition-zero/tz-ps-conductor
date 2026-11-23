import { fireEvent } from "@testing-library/react";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { HttpResponse, http } from "msw";
import { describe, expect, test, vi } from "vitest";
import {
	forgetLoadedDrafts,
	readSeriesDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import { stubChartBox } from "#/test/canvas";
import { storeDraft } from "#/test/draft";
import { component, componentPage, network } from "#/test/fixtures";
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
import { startUserpilot } from "#/test/usage-events";

const PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series?attribute=p_max_pu";

const BOTH_HELD = {
	series: { generators: { p_max_pu: { "ES1-solar": 3, "ES1-ccgt": 3 } } },
};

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
	return screen.findByRole("region", { name: "Draft" });
}

// The save goes on after its request, until it empties the draft.
async function saved() {
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Draft" })).toBeNull(),
	);
}

async function reapply() {
	const dialog = within(
		await screen.findByRole("dialog", { name: /^Re-apply your changes/ }),
	);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Keep my edits" }),
	);
	await userEvent.click(
		await dialog.findByRole("button", { name: "Save version…" }),
	);
	return within(
		await screen.findByRole("dialog", { name: "Save a new version" }),
	);
}

async function openSave() {
	await userEvent.click(
		within(await draftBar()).getByRole("button", { name: "Save version…" }),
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
	).toHaveTextContent("2030-01-01 02:00");
	expect(
		await within(
			screen.getByTestId(gridTestId.headerCell("ES1-ccgt")),
		).findByText("ES1 · 1, no series"),
	).toBeInTheDocument();
});

test("copying a timestep cell copies the axis' own label, not the one the grid shows", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	await renderPage();
	await user.click(await screen.findByTestId(gridTestId.cell("1", "timestep")));

	// Act
	await user.keyboard("{Control>}c{/Control}");

	// Assert
	expect(await navigator.clipboard.readText()).toBe("2030-01-01T01:00");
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
	forgetLoadedDrafts();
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
		await screen.findByText("This browser would not store your draft."),
	).toBeInTheDocument();
	expect(
		screen.getAllByText(
			"It is kept in this tab only and will be lost if the page reloads. Save it soon.",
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
		await screen.findByText("This browser would not store your draft."),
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
		expect(dialog.getByLabelText("Title")).toHaveValue(
			"Edit p_max_pu for 2 generators",
		),
	);
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]).toEqual({
		ifMatch: '"v-7"',
		title: "Edit p_max_pu for 2 generators",
		description: null,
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
			screen.queryByRole("region", { name: "Draft" }),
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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(await screen.findByText("Nothing changed.")).toBeInTheDocument();
	expect(patches).toHaveLength(1);
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Draft" }),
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
		within(await draftBar()).getByRole("button", { name: "Save version…" }),
	).toBeDisabled();
});

test("a stale save opens Re-apply, where keeping my edits saves them over the newer version's series", async () => {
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
		server.use(
			http.get("*/projects/:project/networks/:name/series", ({ request }) => {
				const at = new URL(request.url).searchParams.get("version") ?? current;
				return HttpResponse.json({
					version_id: at,
					timesteps: LABELS,
					series: {
						generators: {
							p_max_pu: {
								"ES1-solar": at === "v-7" ? [0.1, 0.2, 0.3] : [0.4, 0.2, 0.6],
							},
						},
					},
				});
			}),
		);
		return problemResponse(412, "precondition-failed", "stale");
	});
	await renderPage();
	await editCell(1, "ES1-solar", "0.5");

	// Act
	const dialog = await openSave();
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	const again = await reapply();
	await userEvent.click(again.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(2));
	expect(patches.map((patch) => patch.ifMatch)).toEqual(['"v-7"', '"v-8"']);
	expect(patches[1]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.4, 0.5, 0.6] } },
	});
	await saved();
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
			const at = query.get("version") ?? version();
			return HttpResponse.json({
				version_id: at,
				timesteps: LABELS,
				series: { generators: { p_set: byVersion[at] ?? {} } },
			});
		}),
	);
}

test("after a Re-apply, Save rebuilds each series from the newer version's values", async () => {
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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));
	const again = await reapply();
	await userEvent.click(again.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(2));
	expect(patches[1]).toMatchObject({
		ifMatch: '"v-8"',
		body: { generators: { p_set: { "ES1-solar": [4, 9, 6] } } },
	});
	await saved();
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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: /^Re-apply your changes/ }),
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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.1, 0.5, 0.3] } },
	});
	await saved();
});

test("a long time axis is read whole in one request and saved whole", async () => {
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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1), { timeout: 30_000 });
	expect(reads.slice(0, 2)).toEqual([
		{
			offset: null,
			limit: null,
			version: null,
			components: ["ES1-solar", "ES1-ccgt"],
		},
		{
			offset: null,
			limit: null,
			version: null,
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
		await screen.findByText(/^Saved (v\d+|a new version)\.$/),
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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(reads).toEqual([["ES1-solar"]]);
	await saved();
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
		within(bar).getByRole("button", { name: "Save version…" }),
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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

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
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("listitem", { name: "Generator ES1-solar p_max_pu" }),
		).toHaveTextContent("value 1 is out of range"),
	);
	expect(
		dialog.getByText("Nothing was saved. Your draft is kept."),
	).toBeInTheDocument();
});

test("a paste on the page that misses a timestep opens Import a sheet with the pasted rows", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await cell(0, "ES1-solar");

	// Act
	await userEvent.paste(
		[
			"timestep\tES1-solar",
			...LABELS.slice(0, 2).map((label) => `${label}\t0.4`),
		].join("\n"),
	);

	// Assert
	const dialog = within(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	);
	expect(
		await dialog.findByRole("button", { name: "Import 1 series" }),
	).toBeEnabled();
});

test("a paste on the page that fits every timestep and names its components goes into the draft without a dialog", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await cell(0, "ES1-solar");

	// Act
	await userEvent.paste(
		[
			"Timestep\tES1-solar\tES1-ccgt",
			...LABELS.map((label, index) => `${label}\t0.${index + 4}\t${index}`),
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByText("Pasted 5 changed values into the draft."),
	).toBeInTheDocument();
	expect(await cell(2, "ES1-solar")).toHaveTextContent("0.6");
	expect(await cell(2, "ES1-ccgt")).toHaveTextContent("2");
	expect(screen.getByText("5 cells edited")).toBeInTheDocument();
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("a paste whose columns name one component twice opens Import a sheet", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await cell(0, "ES1-solar");

	// Act
	await userEvent.paste(
		[
			"Timestep\tES1-solar\tES1-solar [per unit]",
			...LABELS.map((label) => `${label}\t0.4\t0.5`),
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeInTheDocument();
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.1");
});

test("a heading naming a component off the page, named like one on it with a unit, opens Import a sheet", async () => {
	// Arrange
	arrangeSeries({ series: { generators: { p_max_pu: { gas: 3 } } } });
	server.use(
		getListComponentsMockHandler(
			componentPage([
				component("Generator", "gas", { bus: "ES1" }),
				component("Generator", "gas [MW]", { bus: "ES1" }),
			]),
		),
	);
	serveTypeSeries({ gas: [0.1, 0.2, 0.3] });
	await renderPage();
	await userEvent.click(screen.getByRole("combobox", { name: "Series" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "With a series" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("columnheader", { name: /gas \[MW\]/ }),
		).toBeNull(),
	);
	await cell(0, "gas");

	// Act
	await userEvent.paste(
		["Timestep\tgas [MW]", ...LABELS.map((label) => `${label}\t0.9`)].join(
			"\n",
		),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeInTheDocument();
	expect(await cell(0, "gas")).toHaveTextContent("0.1");
});

test("a heading naming a component the draft made, off the page, named like one on it with a unit, opens Import a sheet", async () => {
	// Arrange
	arrangeSeries({ series: { generators: { p_max_pu: { gas: 3 } } } });
	server.use(
		getListComponentsMockHandler(
			componentPage([component("Generator", "gas", { bus: "ES1" })]),
		),
	);
	serveTypeSeries({ gas: [0.1, 0.2, 0.3] });
	storeDraft(
		[
			{
				op: "create",
				type: "generators",
				name: "gas [MW]",
				body: { bus: "ES1" },
			},
		],
		{ baseVersion: "v-7" },
	);
	await renderPage();
	await userEvent.click(screen.getByRole("combobox", { name: "Series" }));
	await userEvent.click(
		await screen.findByRole("option", { name: "With a series" }),
	);
	await waitFor(() =>
		expect(
			screen.queryByRole("columnheader", { name: /gas \[MW\]/ }),
		).toBeNull(),
	);
	await cell(0, "gas");

	// Act
	await userEvent.paste(
		["Timestep\tgas [MW]", ...LABELS.map((label) => `${label}\t0.9`)].join(
			"\n",
		),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import p_max_pu" }),
	).toBeInTheDocument();
	expect(await cell(0, "gas")).toHaveTextContent("0.1");
});

test("Copy all pasted back changes nothing, a component without a series included", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	await renderPage();
	await cell(0, "ES1-solar");
	await user.click(rangeTool("Copy all"));
	const copied = await navigator.clipboard.readText();

	// Act
	await user.paste(copied);

	// Assert
	expect(
		await screen.findByText("The pasted values match the series."),
	).toBeInTheDocument();
	expect(screen.queryByText(/cells? edited/)).toBeNull();
});

test("a timestep table pasted from the right-click menu on one cell replaces the series", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	await renderPage();
	await navigator.clipboard.writeText(
		[
			"Timestep\tES1-solar",
			...LABELS.map((label, index) => `${label}\t0.${index + 4}`),
		].join("\n"),
	);

	// Act
	await pasteFromMenu(user, await cell(1, "ES1-solar"));

	// Assert
	await waitFor(async () =>
		expect(await cell(0, "ES1-solar")).toHaveTextContent("0.4"),
	);
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.5");
});

test("a timestep table pasted on one focused cell replaces the series rather than writing from that cell", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await userEvent.click(await cell(1, "ES1-solar"));

	// Act
	await userEvent.paste(
		[
			"Timestep\tES1-solar",
			...LABELS.map((label, index) => `${label}\t0.${index + 4}`),
		].join("\n"),
	);

	// Assert
	await waitFor(async () =>
		expect(await cell(0, "ES1-solar")).toHaveTextContent("0.4"),
	);
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.5");
	expect(await cell(2, "ES1-solar")).toHaveTextContent("0.6");
});

test("a click on the chart moves the grid to that timestep", async () => {
	// Arrange
	const restoreBox = stubChartBox(600, 160);
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const { container } = await renderPage();
	await cell(0, "ES1-solar");
	const over = await waitFor(() => {
		const found = container.querySelector<HTMLElement>(".u-over");
		expect(found).not.toBeNull();
		return found as HTMLElement;
	});

	// Act
	fireEvent.mouseMove(over, { clientX: 300, clientY: 40 });
	fireEvent.mouseDown(over, { clientX: 300, clientY: 40 });
	fireEvent.mouseUp(document, { clientX: 300, clientY: 40 });
	fireEvent.click(over, { clientX: 300, clientY: 40 });

	// Assert
	await waitFor(async () =>
		expect(
			await screen.findByTestId(gridTestId.cell("2", "timestep")),
		).toHaveFocus(),
	);
	restoreBox();
});

async function pasteFromMenu(
	user: ReturnType<typeof userEvent.setup>,
	target: HTMLElement,
) {
	await user.pointer({ keys: "[MouseRight]", target });
	const menu = within(await screen.findByRole("menu"));
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));
}

function rangeTool(name: string) {
	return within(screen.getByRole("toolbar", { name: "Range tools" })).getByRole(
		"button",
		{ name },
	);
}

test("Copy in the range tools copies the selected cells", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	await renderPage();
	await select(user, [0, "ES1-solar"], [1, "ES1-solar"]);

	// Act
	await user.click(rangeTool("Copy"));

	// Assert
	expect(await navigator.clipboard.readText()).toBe("0.1\n0.2");
});

test("Copy all in the range tools, with no cells selected, copies every timestep with the headers", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	await renderPage();
	await cell(0, "ES1-solar");

	// Act
	await user.click(rangeTool("Copy all"));

	// Assert
	const rows = (await navigator.clipboard.readText()).split("\n");
	expect(rows).toHaveLength(4);
	expect(rows[0]).toContain("ES1-solar");
	expect(rows[2]?.split("\t").slice(0, 2)).toEqual(["2030-01-01T01:00", "0.2"]);
});

test("Paste writes where the selection was when it was clicked, though the clipboard answers after the selection moves", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	await renderPage();
	let answer = (_text: string) => {};
	vi.spyOn(navigator.clipboard, "readText").mockReturnValue(
		new Promise((resolve) => {
			answer = resolve;
		}),
	);
	await user.click(await cell(0, "ES1-solar"));
	await pasteFromMenu(user, await cell(0, "ES1-solar"));

	// Act
	await user.click(await cell(2, "ES1-solar"));
	answer("0.9");

	// Assert
	await waitFor(async () =>
		expect(await cell(0, "ES1-solar")).toHaveTextContent("0.9"),
	);
	expect(await cell(2, "ES1-solar")).toHaveTextContent("0.3");
});

test("Paste in the right-click menu writes the clipboard's cells from the cell clicked", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	await renderPage();
	await navigator.clipboard.writeText("0.7\n0.8");

	// Act
	await user.pointer({
		keys: "[MouseRight]",
		target: await cell(1, "ES1-solar"),
	});
	const menu = within(await screen.findByRole("menu"));
	await user.click(menu.getByRole("menuitem", { name: /^Paste/ }));

	// Assert
	await waitFor(async () =>
		expect(await cell(2, "ES1-solar")).toHaveTextContent("0.8"),
	);
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.7");
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.1");
});

test("a Paste whose clipboard answers after the grid has closed writes nothing", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	const { unmount } = await renderPage();
	let answer = (_text: string) => {};
	const answered = new Promise<string>((resolve) => {
		answer = resolve;
	});
	vi.spyOn(navigator.clipboard, "readText").mockReturnValue(answered);
	await user.click(await cell(0, "ES1-solar"));
	await pasteFromMenu(user, await cell(0, "ES1-solar"));

	// Act
	unmount();
	answer("0.9");
	await answered;
	forgetLoadedDrafts();
	await renderPage();

	// Assert
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.1");
	expect(screen.queryByRole("region", { name: "Draft" })).toBeNull();
});

test("Paste the browser refuses to read the clipboard for says to use the keyboard instead", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const user = userEvent.setup();
	await renderPage();
	vi.spyOn(navigator.clipboard, "readText").mockRejectedValue(
		new DOMException("Read permission denied.", "NotAllowedError"),
	);
	await user.click(await cell(0, "ES1-solar"));

	// Act
	await pasteFromMenu(user, await cell(0, "ES1-solar"));

	// Assert
	expect(
		await screen.findByText(
			/^Could not read the clipboard\. Press .*V in the grid\.$/,
		),
	).toBeInTheDocument();
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.1");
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
	await screen.findByTestId(gridTestId.cell("1", "ES1-solar"), undefined, {
		timeout: 30_000,
	});
	await userEvent.type(filter, "0.5");
	await waitFor(
		() =>
			expect(
				screen.queryByTestId(gridTestId.cell("1", "ES1-solar")),
			).not.toBeInTheDocument(),
		{ timeout: 30_000 },
	);

	// Act
	await userEvent.click(await cell(0, "ES1-solar"));
	await userEvent.paste("0.7\n0.8\n0.9");

	// Assert
	expect(
		await screen.findByText(
			"1 pasted cell past the grid's edge left out.",
			undefined,
			{ timeout: 30_000 },
		),
	).toBeInTheDocument();
	await userEvent.clear(filter);
	await waitFor(
		async () => expect(await cell(2, "ES1-solar")).toHaveTextContent("0.8"),
		{ timeout: 30_000 },
	);
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.7");
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2");
	expect(screen.getByText("2 cells edited")).toBeInTheDocument();
}, 120_000);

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
		).toHaveTextContent("2030-01-01 01:00");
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
			screen.queryByRole("region", { name: "Draft" }),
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

test("saving the series draft sends series_edited once, with the component type and no name", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	capturePatches();
	await renderPage();
	await editCell(1, "ES1-solar", "0.5");
	await editCell(2, "ES1-ccgt", "0.7");
	const dialog = await openSave();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Save version" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("region", { name: "Draft" }),
		).not.toBeInTheDocument(),
	);
	expect(
		track.mock.calls.filter(([event]) => event === "series_edited"),
	).toEqual([["series_edited", { component_type: "generators" }]]);
});

test("a draft begun by typing a cell records the time axis it was typed against", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();

	// Act
	await editCell(1, "ES1-solar", "0.5");

	// Assert
	await waitFor(() =>
		expect(readSeriesDraft("Iberia 2035", "iberia-base")?.draft).toMatchObject({
			baseVersion: "v-7",
			baseAxis: { count: 3, first: LABELS[0], last: LABELS[2] },
		}),
	);
});
