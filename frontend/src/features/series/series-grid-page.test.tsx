import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { network } from "#/test/fixtures";
import {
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
	arrangeSeries,
	openSheet,
	serveSeries,
	serveTypeSeries,
} from "#/test/series";
import { server } from "#/test/server";
import {
	forgetLoadedSeriesDrafts,
	writeSeriesDraft,
} from "./series-draft-store";

const PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series/p_max_pu";

interface Patch {
	ifMatch: string | null;
	title: string | null;
	description: string | null;
	body: unknown;
}

function capturePatches(answer?: () => Response | undefined) {
	const patches: Patch[] = [];
	server.use(
		http.patch(
			"*/projects/:project/networks/:name/series",
			async ({ request }) => {
				const query = new URL(request.url).searchParams;
				patches.push({
					ifMatch: request.headers.get("If-Match"),
					title: query.get("title"),
					description: query.get("description"),
					body: await request.json(),
				});
				return (
					answer?.() ??
					HttpResponse.json({
						version_id: "v-10",
						version_number: 10,
						title: query.get("title") ?? "update series",
						created_at: "2026-10-11T09:00:00Z",
						parent_version_id: "v-7",
						authoring_run_id: null,
						restored_from: null,
						copied_from: null,
					})
				);
			},
		),
	);
	return patches;
}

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
	expect(screen.getByText("per unit · no series")).toBeInTheDocument();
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
		await screen.findByText("This browser would not store your edits"),
	).toBeInTheDocument();
	expect(
		screen.getAllByText(
			"They are kept in this tab only and will be lost if the page reloads. Save them soon.",
		),
	).toHaveLength(1);
	expect(screen.getByText("2 cells edited")).toBeInTheDocument();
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

test("the series sheet opens the grid for its attribute", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.1, 0.2, 0.3], ["2030-01-01T00:00"]);
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");

	// Act
	await userEvent.click(sheet.getByRole("link", { name: "Edit in grid" }));

	// Assert
	expect(
		await screen.findByRole("heading", { level: 1, name: /p_max_pu/ }),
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

test("Fill down copies the focused cell to every timestep down to the one chosen", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await userEvent.click(await cell(0, "ES1-solar"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Fill down…" }));
	const dialog = within(await screen.findByRole("dialog"));
	const to = dialog.getByLabelText("To");
	await userEvent.clear(to);
	await userEvent.type(to, "2030-01-01T01:00");
	await userEvent.click(dialog.getByRole("button", { name: "Fill" }));

	// Assert
	await waitFor(async () =>
		expect(await cell(1, "ES1-solar")).toHaveTextContent("0.1"),
	);
	expect(await cell(2, "ES1-solar")).toHaveTextContent("0.3");
	expect(screen.getByText("1 cell edited")).toBeInTheDocument();
});

test("Fill down refuses a focused cell that is not a number", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await editCell(0, "ES1-solar", "abc");
	await userEvent.click(await cell(0, "ES1-solar"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Fill down…" }));
	const dialog = within(await screen.findByRole("dialog"));
	await userEvent.click(dialog.getByRole("button", { name: "Fill" }));

	// Assert
	expect(
		await dialog.findByText("Not a number, so it cannot be filled down."),
	).toBeInTheDocument();
	expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2");
	expect(screen.getByText("1 cell edited")).toBeInTheDocument();
});

test("Fill down from the last timestep is refused, and the dialog stays open", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await userEvent.click(await cell(2, "ES1-solar"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Fill down…" }));
	const dialog = within(await screen.findByRole("dialog"));
	await userEvent.click(dialog.getByRole("button", { name: "Fill" }));

	// Assert
	expect(
		await dialog.findByText("Comes at or before the cell it fills from."),
	).toBeInTheDocument();
	expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("Set range writes one value over a span of timesteps", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await userEvent.click(await cell(1, "ES1-ccgt"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Set range…" }));
	const dialog = within(await screen.findByRole("dialog"));
	await userEvent.type(dialog.getByLabelText("Value"), "-inf");
	await userEvent.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	await waitFor(async () =>
		expect(await cell(2, "ES1-ccgt")).toHaveTextContent("-Infinity"),
	);
	expect(await cell(1, "ES1-ccgt")).toHaveTextContent("-Infinity");
	expect(await cell(0, "ES1-ccgt")).toHaveTextContent("1");
});

test("a value that is not a number is refused by Set range", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3] });
	await renderPage();
	await userEvent.click(await cell(1, "ES1-ccgt"));

	// Act
	await userEvent.click(screen.getByRole("button", { name: "Set range…" }));
	const dialog = within(await screen.findByRole("dialog"));
	await userEvent.type(dialog.getByLabelText("Value"), "1,5");
	await userEvent.click(dialog.getByRole("button", { name: "Set" }));

	// Assert
	expect(await dialog.findByText("Not a number.")).toBeInTheDocument();
	expect(screen.queryByText(/cells? edited/)).not.toBeInTheDocument();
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
	await userEvent.click(screen.getByRole("button", { name: "Undo" }));

	// Assert
	await waitFor(async () =>
		expect(await cell(1, "ES1-solar")).toHaveTextContent("0.2"),
	);
	expect(await cell(0, "ES1-solar")).toHaveTextContent("0.1");
	expect(await cell(2, "ES1-solar")).toHaveTextContent("0.9");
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
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled(),
	);

	// Act
	await act(() =>
		router.navigate({ to: PAGE.replace("iberia-base", "iberia-copy") }),
	);

	// Assert
	await waitFor(async () =>
		expect(await cell(0, "ES1-solar")).toHaveTextContent("0.6"),
	);
	expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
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
