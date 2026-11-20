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

test("a component the draft creates offers Add series, as a saved one does", async () => {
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
	expect(button).toBeEnabled();
	expect(button).toHaveAttribute("title", "Add series");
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

test("a column header's help button and series link take Tab in turn from the header cell, and Enter on the link does not sort", async () => {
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
	const help = within(cell).getByRole("button", { name: /^About / });
	cell.focus();

	// Act
	await user.tab();

	// Assert
	expect(help).toHaveFocus();

	// Act
	await user.tab();

	// Assert
	expect(link).toHaveFocus();

	// Act
	await user.tab({ shift: true });
	await user.tab({ shift: true });

	// Assert
	expect(cell).toHaveFocus();

	// Act
	await user.tab();
	await user.tab();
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

test("Enter on a series-capable cell without a series edits its value, never opening the series panel", async () => {
	// Arrange
	arrangeSeries();
	await renderComponentGrid();
	const user = userEvent.setup();
	await user.click(
		await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_max_pu")),
	);

	// Act
	await user.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("textbox", { name: "P Max Pu" }),
	).toBeVisible();
	await new Promise((settled) => setTimeout(settled, 300));
	expect(screen.getAllByRole("dialog")).toHaveLength(1);
	expect(
		screen.queryByRole("dialog", { name: "ES1-ccgt · p_max_pu" }),
	).toBeNull();
});

test("Enter on a cell that holds a series opens its series panel", async () => {
	// Arrange
	arrangeSeries();
	await renderComponentGrid();
	const user = userEvent.setup();
	await user.click(
		await screen.findByTestId(gridTestId.cell("ES1-solar", "p_max_pu")),
	);

	// Act
	await user.keyboard("{Enter}");

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "ES1-solar · p_max_pu" }),
	).toBeVisible();
});

test("the right-click menu of a series-capable cell without a series offers Add series, which opens the panel", async () => {
	// Arrange
	arrangeSeries();
	await renderComponentGrid();
	const user = userEvent.setup();
	const cell = await screen.findByTestId(
		gridTestId.cell("ES1-ccgt", "p_max_pu"),
	);

	// Act
	await user.click(cell);
	await user.pointer({ keys: "[MouseRight]", target: cell });
	await user.click(await screen.findByRole("menuitem", { name: "Add series" }));

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "ES1-ccgt · p_max_pu" }),
	).toBeVisible();
});

test.each([
	["a cell that holds a series", "ES1-solar", "p_max_pu"],
	["a cell that takes no series", "ES1-ccgt", "p_nom"],
])(
	"the right-click menu of %s offers no Add series",
	async (_, row, column) => {
		// Arrange
		arrangeSeries();
		await renderComponentGrid();
		const user = userEvent.setup();
		const cell = await screen.findByTestId(gridTestId.cell(row, column));

		// Act
		await user.pointer({ keys: "[MouseRight]", target: cell });

		// Assert
		await screen.findByRole("menuitem", { name: /^Set selected cells/ });
		expect(screen.queryByRole("menuitem", { name: "Add series" })).toBeNull();
	},
);
