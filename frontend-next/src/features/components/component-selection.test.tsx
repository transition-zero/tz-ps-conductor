import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";

const FIELDS: FieldDescription[] = [
	field("carrier", { value_type: "string", rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
];

const generator = (name: string, p_nom: number) =>
	({
		component_type: "Generator",
		name,
		carrier: "gas",
		p_nom,
	}) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", 1600),
	generator("Z2 wind", 900),
	generator("Z3 solar", 300),
];

beforeEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		versionRows: { generators: GENERATORS },
	});
});

async function open(at = `${NETWORK}/components/generators`) {
	await renderWithRouter({ initialLocation: at });
	await screen.findByTestId(
		gridTestId.cell("Z1 gas", "name"),
		{},
		{ timeout: 5000 },
	);
}

const cell = (row: string, column: string) =>
	screen.getByTestId(gridTestId.cell(row, column));

const tick = async (row: string) =>
	userEvent.click(screen.getByTestId(gridTestId.selectionColumnCheckbox(row)));

const bar = () => within(screen.getByRole("toolbar", { name: "Selected" }));

async function rightClick(row: string, column: string) {
	await userEvent.pointer({ keys: "[MouseRight]", target: cell(row, column) });
	return within(await screen.findByRole("menu"));
}

function deleted(name: string) {
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{ op: "delete", type: "generators", name, cascade: false, referrers: [] },
		],
		series: {},
	});
}

test("ticking rows brings up the selection bar with its count and actions", async () => {
	// Arrange
	await open();
	expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull();

	// Act
	await tick("Z1 gas");
	await tick("Z3 solar");

	// Assert
	expect(bar().getByText("2 selected")).toBeVisible();
	expect(
		bar()
			.getAllByRole("button")
			.map((each) => each.textContent || each.getAttribute("aria-label")),
	).toEqual(["Duplicate", "Export selected", "Delete", "Clear selection"]);
});

test("Duplicate and Delete in the bar wait for the rungs that write them", async () => {
	// Arrange
	await open();

	// Act
	await tick("Z1 gas");

	// Assert
	expect(bar().getByRole("button", { name: "Duplicate" })).toBeDisabled();
	expect(bar().getByRole("button", { name: "Delete" })).toBeDisabled();
	expect(bar().getByRole("button", { name: "Export selected" })).toBeEnabled();
});

test("Clear selection unticks every row and puts the bar away", async () => {
	// Arrange
	await open();
	await tick("Z1 gas");
	await tick("Z2 wind");

	// Act
	await userEvent.click(bar().getByRole("button", { name: "Clear selection" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("toolbar", { name: "Selected" })).toBeNull(),
	);
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
	).not.toBeChecked();
});

test("the header box ticks every row", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		screen.getByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	);

	// Assert
	expect(bar().getByText("3 selected")).toBeVisible();
});

test("an edit keeps the ticks", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await tick("Z1 gas");
	await tick("Z2 wind");

	// Act
	await user.dblClick(cell("Z3 solar", "p_nom"));
	const input = await screen.findByRole("textbox", { name: "P nom" });
	await user.clear(input);
	await user.type(input, "500{Enter}");
	await waitFor(() =>
		expect(cell("Z3 solar", "p_nom")).toHaveTextContent("500"),
	);

	// Assert
	expect(bar().getByText("2 selected")).toBeVisible();
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z2 wind")),
	).toBeChecked();
});

describe("Export selected", () => {
	const downloads = captureDownloads();

	test("downloads the ticked rows alone, and says how many", async () => {
		// Arrange
		await open();
		await tick("Z1 gas");
		await tick("Z3 solar");

		// Act
		await userEvent.click(
			bar().getByRole("button", { name: "Export selected" }),
		);

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(downloads[0]?.fileName).toBe("generators-selected.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","carrier","p_nom"',
			'"Z1 gas","gas","1600"',
			'"Z3 solar","gas","300"',
		]);
		expect(
			await screen.findByText("Exported 2 selected rows as CSV"),
		).toBeVisible();
	});
});

test("an earlier version has no row checkboxes", async () => {
	// Act
	await open(`${NETWORK}/versions/v3/components/generators`);

	// Assert
	expect(
		screen.queryByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
	).toBeNull();
	expect(
		screen.queryByTestId(gridTestId.headerCheckbox("ag-Grid-SelectionColumn")),
	).toBeNull();
});

describe("the menu's Delete", () => {
	test("counts the rows the range covers when none is ticked", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("Z1 gas", "p_nom"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick("Z2 wind", "p_nom");

		// Assert
		const item = menu.getByRole("menuitem", { name: "Delete 2 generators" });
		expect(item).toHaveAttribute("aria-disabled", "true");
	});

	test("counts the ticked rows when any is", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await tick("Z3 solar");
		await user.click(cell("Z1 gas", "p_nom"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick("Z2 wind", "p_nom");

		// Assert
		expect(
			menu.getByRole("menuitem", { name: "Delete 1 generator" }),
		).toBeVisible();
	});

	test("leaves out a row the draft already deletes", async () => {
		// Arrange
		deleted("Z2 wind");
		const user = userEvent.setup();
		await open();
		await user.click(cell("Z1 gas", "p_nom"));
		await user.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick("Z2 wind", "p_nom");

		// Assert
		expect(
			menu.getByRole("menuitem", { name: "Delete 2 generators" }),
		).toBeVisible();
	});

	test("is not offered on an earlier version", async () => {
		// Arrange
		await open(`${NETWORK}/versions/v3/components/generators`);

		// Act
		const menu = await rightClick("Z1 gas", "p_nom");

		// Assert
		expect(menu.queryByRole("menuitem", { name: /^Delete/ })).toBeNull();
	});
});
