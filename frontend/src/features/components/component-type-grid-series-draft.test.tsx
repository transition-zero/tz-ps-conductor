import { expect, test } from "vitest";
import { writeSeriesDraft } from "#/features/series/series-draft-store";
import { gridTestId } from "#/lib/data-grid/testing";
import { renderComponentGrid } from "#/test/networks";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { arrangeSeries, capturePatches, serveTypeSeries } from "#/test/series";

const PROJECT = "Iberia 2035";
const NETWORK = "iberia-base";
const GRID =
	"/projects/Iberia%202035/networks/iberia-base/components/generators";
const SERIES_PAGE = `${GRID}/series/p_max_pu`;

function draftBar() {
	return screen.findByRole("region", { name: "Series draft" });
}

async function saveFromBar() {
	await userEvent.click(
		within(await draftBar()).getByRole("button", { name: "Save as version…" }),
	);
	const dialog = within(await screen.findByRole("dialog", { name: /^Save / }));
	await userEvent.click(
		dialog.getByRole("button", { name: "Save as a new version" }),
	);
}

test("a series draft shows on the type grid page with its count", async () => {
	// Arrange
	arrangeSeries();
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});

	// Act
	await renderComponentGrid();

	// Assert
	const bar = within(await draftBar());
	expect(bar.getByText("1 series changed")).toBeInTheDocument();
	expect(bar.getByText(/Generator p_max_pu ×1/)).toBeInTheDocument();
});

test("saving the series draft from the type grid page reads only the edited components", async () => {
	// Arrange
	arrangeSeries();
	const reads = serveTypeSeries({
		"ES1-solar": [0.1, 0.2, 0.3],
		"ES1-ccgt": [1, 1, 1],
	});
	const patches = capturePatches();
	writeSeriesDraft(PROJECT, NETWORK, {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 1: "0.5" } } } },
	});
	await renderComponentGrid();

	// Act
	await saveFromBar();

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(reads.map((read) => read.components)).toEqual([["ES1-solar"]]);
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.1, 0.5, 0.3] } },
	});
});

test("a series edited on the series grid page shows on the type grid page and saves as one PATCH", async () => {
	// Arrange
	arrangeSeries();
	serveTypeSeries({ "ES1-solar": [0.1, 0.2, 0.3], "ES1-ccgt": [1, 1, 1] });
	const patches = capturePatches();
	const { router } = await renderWithRouter({ initialLocation: SERIES_PAGE });
	await userEvent.dblClick(
		await screen.findByTestId(gridTestId.cell("1", "ES1-solar")),
	);
	const input = await screen.findByRole("textbox", {
		name: "ES1-solar at 2030-01-01T01:00",
	});
	await userEvent.clear(input);
	await userEvent.type(input, "0.5{Enter}");
	await draftBar();

	// Act
	await router.navigate({ href: GRID });
	await screen.findByTestId(gridTestId.cell("ES1-solar", "p_max_pu"));
	await saveFromBar();

	// Assert
	await waitFor(() => expect(patches).toHaveLength(1));
	expect(patches[0]?.body).toEqual({
		generators: { p_max_pu: { "ES1-solar": [0.1, 0.5, 0.3] } },
	});
});
