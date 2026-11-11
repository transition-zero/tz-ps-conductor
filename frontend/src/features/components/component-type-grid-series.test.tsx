import { expect, test } from "vitest";
import { gridTestId } from "#/lib/data-grid/testing";
import { storeDraft } from "#/test/draft";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { arrangeSeries } from "#/test/series";
import { server } from "#/test/server";
import { createComponent, emptyDraft } from "./draft/draft";

const SERIES_PAGE =
	"/projects/Iberia%202035/networks/iberia-base/components/generators/series";

async function cellOf(row: string, column: string) {
	return within(await screen.findByTestId(gridTestId.cell(row, column)));
}

test("a series-capable cell without a series offers a small Add series icon button, and one with a series shows its length", async () => {
	// Arrange
	arrangeSeries();

	// Act
	await renderComponentGrid();

	// Assert
	const empty = await cellOf("ES1-ccgt", "p_max_pu");
	expect(
		empty.getByRole("button", { name: "Add series for p_max_pu of ES1-ccgt" }),
	).toHaveAttribute("title", "Add series");
	expect(
		empty.getByRole("button", { name: "Add series for p_max_pu of ES1-ccgt" }),
	).toHaveTextContent(/^$/);
	const held = await cellOf("ES1-solar", "p_max_pu");
	expect(
		held.getByRole("button", { name: "Open the p_max_pu series of ES1-solar" }),
	).toHaveTextContent("Series · 3");
	expect(
		(await cellOf("ES1-ccgt", "p_nom")).queryByRole("button", {
			name: /^Add series/,
		}),
	).toBeNull();
});

test("double-clicking a series-capable cell without a series edits its value, never opening the series panel", async () => {
	// Arrange
	arrangeSeries();
	await renderComponentGrid();
	const cell = await screen.findByTestId(
		gridTestId.cell("ES1-ccgt", "p_max_pu"),
	);

	// Act
	await userEvent.dblClick(cell);

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "P Max Pu" }),
	).toBeVisible();
	expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

test("a component the draft creates shows Add series disabled, saying to save it first", async () => {
	// Arrange
	arrangeSeries();
	storeDraft(
		[
			...createComponent(emptyDraft("v-7"), "generators", {
				name: "ES1-new",
				bus: "ES1",
			}).entries,
		],
		{ baseVersion: "v-7" },
	);

	// Act
	await renderComponentGrid();

	// Assert
	const created = await cellOf("ES1-new", "p_max_pu");
	const button = created.getByRole("button", {
		name: "Add series for p_max_pu of ES1-new",
	});
	expect(button).toBeDisabled();
	expect(button).toHaveAttribute("title", "Save the component first");
});

test("a column header says how many series it holds, and links to that attribute's series page", async () => {
	// Arrange
	arrangeSeries({
		series: {
			generators: { p_max_pu: { "ES1-solar": 3, "ES1-ccgt": 3 } },
		},
	});

	// Act
	await renderComponentGrid();

	// Assert
	const header = within(
		await screen.findByTestId(gridTestId.headerCell("p_max_pu")),
	);
	expect(await header.findByRole("link", { name: "2 series" })).toHaveAttribute(
		"href",
		`${SERIES_PAGE}?attribute=p_max_pu`,
	);
	expect(
		within(screen.getByTestId(gridTestId.headerCell("p_set"))).queryByText(
			/series/,
		),
	).toBeNull();
});

test("the series link in a column header takes Tab and Enter from the header cell, and Enter does not sort", async () => {
	// Arrange
	arrangeSeries({
		series: {
			generators: { p_max_pu: { "ES1-solar": 3, "ES1-ccgt": 3 } },
		},
	});
	const { router } = await renderComponentGrid();
	const user = userEvent.setup();
	const cell = await screen.findByTestId(gridTestId.headerCell("p_max_pu"));
	const link = await within(cell).findByRole("link", { name: "2 series" });
	cell.focus();

	// Act
	await user.tab();

	// Assert
	expect(link).toHaveFocus();

	// Act
	await user.keyboard("{Enter}");

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(decodeURI(SERIES_PAGE)),
	);
	expect(router.state.location.searchStr).toBe("?attribute=p_max_pu");
	expect(cell).not.toHaveAttribute("aria-sort", "ascending");
});

test.each([
	["a click", undefined],
	["a Control-click", "Control"],
	["a Meta-click", "Meta"],
] as const)(
	"%s on the series link in a column header does not sort the column",
	async (_, modifier) => {
		// Arrange
		arrangeSeries({
			series: {
				generators: { p_max_pu: { "ES1-solar": 3, "ES1-ccgt": 3 } },
			},
		});
		await renderComponentGrid();
		const user = userEvent.setup();
		const cell = await screen.findByTestId(gridTestId.headerCell("p_max_pu"));
		const link = await within(cell).findByRole("link", { name: "2 series" });

		// Act
		if (modifier !== undefined) {
			await user.keyboard(`{${modifier}>}`);
		}
		await user.click(link);

		// Assert
		expect(cell).not.toHaveAttribute("aria-sort", "ascending");
		expect(cell).not.toHaveAttribute("aria-sort", "descending");
	},
);

test("a header with one series says so in the singular", async () => {
	// Arrange
	arrangeSeries();

	// Act
	await renderComponentGrid();

	// Assert
	const header = within(
		await screen.findByTestId(gridTestId.headerCell("p_max_pu")),
	);
	expect(
		await header.findByRole("link", { name: "1 series" }),
	).toBeInTheDocument();
});

test("Edit series opens the series page of the first attribute holding a series", async () => {
	// Arrange
	arrangeSeries({ series: { generators: { p_set: { "ES1-ccgt": 3 } } } });

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		await screen.findByRole("link", { name: "Edit series" }),
	).toHaveAttribute("href", `${SERIES_PAGE}?attribute=p_set`);
});

test("Edit series falls back to the first series-capable attribute when none holds a series", async () => {
	// Arrange
	arrangeSeries({ series: {} });

	// Act
	await renderComponentGrid();

	// Assert
	expect(
		await screen.findByRole("link", { name: "Edit series" }),
	).toHaveAttribute("href", `${SERIES_PAGE}?attribute=p_max_pu`);
});

test("drawing the grid reads no series value", async () => {
	// Arrange
	arrangeSeries();
	const requested: string[] = [];
	server.events.on("request:start", ({ request }) => {
		requested.push(new URL(request.url).pathname);
	});

	// Act
	await renderComponentGrid();
	await cellOf("ES1-solar", "p_max_pu");
	await screen.findByRole("button", {
		name: "Open the p_max_pu series of ES1-solar",
	});

	// Assert
	expect(requested.some((path) => path.endsWith("/series:index"))).toBe(true);
	expect(requested.filter((path) => /\/series(\/|$)/.test(path))).toEqual([]);
});
