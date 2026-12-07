import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getListFrameworkComponentTypesQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getListFrameworkComponentTypesMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { delay } from "msw";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { ComponentGrid } from "@/features/components/component-grid";
import type { EditScope } from "@/features/components/use-edit-scope";
import type { DraftRow } from "@/features/drafts/draft";
import {
	clearSaved,
	DRAFT_STORE,
	draftKey,
	readDraftRecord,
} from "@/features/drafts/store";
import { arrange, field, GRID, NETWORK, PYPSA, type } from "@/test/components";
import { captureDownloads } from "@/test/download";
import { storeInIndexedDb } from "@/test/indexed-db";
import {
	act,
	renderWithQuery,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";
import { holdElsewhere } from "@/test/web-locks";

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
	const rendered = await renderWithRouter({ initialLocation: at });
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return rendered;
}

const cell = (row: string, column: string) =>
	screen.getByTestId(gridTestId.cell(row, column));

// AG Grid either drops a filtered-out row from the DOM or keeps it hidden.
const expectGoneOrHidden = (row: string, column: string) => {
	const shown = screen.queryByTestId(gridTestId.cell(row, column));
	if (shown) expect(shown).not.toBeVisible();
};

const tick = async (row: string) =>
	userEvent.click(screen.getByTestId(gridTestId.selectionColumnCheckbox(row)));

const bar = () => within(screen.getByRole("toolbar", { name: "Selected" }));

const noBar = () => screen.queryByRole("toolbar", { name: "Selected" });

const filter = async (text: string) => {
	const box = screen.getByRole("searchbox", { name: "Filter rows" });
	await userEvent.clear(box);
	if (text !== "") await userEvent.type(box, text);
};

async function rightClick(row: string, column: string) {
	await userEvent.pointer({ keys: "[MouseRight]", target: cell(row, column) });
	return within(await screen.findByRole("menu"));
}

async function refreshTo(
	queryClient: Awaited<ReturnType<typeof open>>["queryClient"],
	items: ComponentBody[],
) {
	server.use(
		getListComponentsMockHandler({
			version_id: "v7",
			items,
			total: items.length,
			limit: null,
			offset: 0,
		}),
		getGetNetworkSeriesIndexMockHandler({ version_id: "v7", series: {} }),
	);
	await act(async () => {
		void queryClient.invalidateQueries();
	});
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

test("the selection bar stays centred on the grid's card when a window resize lays the panel beside it", async () => {
	// Arrange
	let wide = false;
	const listeners = new Set<() => void>();
	vi.spyOn(window, "matchMedia").mockImplementation(
		(query) =>
			({
				matches: wide && query === "(min-width: 48rem)",
				media: query,
				addEventListener: (_: string, listener: () => void) =>
					listeners.add(listener),
				removeEventListener: (_: string, listener: () => void) =>
					listeners.delete(listener),
			}) as unknown as MediaQueryList,
	);
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
		function (this: HTMLElement) {
			const card = this.hasAttribute("aria-busy");
			return {
				left: card ? (wide ? 100 : 0) : 0,
				width: card ? (wide ? 600 : 400) : 0,
			} as DOMRect;
		},
	);
	vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
		1000,
	);
	await open();
	await tick("Z1 gas");
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());
	expect(screen.getByRole("toolbar", { name: "Selected" })).toHaveStyle({
		left: "200px",
	});

	// Act
	wide = true;
	act(() => {
		for (const listener of listeners) listener();
	});

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("toolbar", { name: "Selected" })).toHaveStyle({
			left: "400px",
		}),
	);
});

test("the selection bar stays inside the window when the grid's card is narrower than it", async () => {
	// Arrange
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
		function (this: HTMLElement) {
			return this.hasAttribute("aria-busy")
				? ({ left: 0, width: 100 } as DOMRect)
				: ({ left: 0, width: 0 } as DOMRect);
		},
	);
	vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
	vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
		1000,
	);
	await open();

	// Act
	await tick("Z1 gas");

	// Assert
	await waitFor(() =>
		expect(screen.getByRole("toolbar", { name: "Selected" })).toHaveStyle({
			left: "166px",
		}),
	);
});

test("the selection bar is no wider than the window less its margins, and its actions scroll inside it", async () => {
	// Arrange
	vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
		1000,
	);
	await open();

	// Act
	await tick("Z1 gas");

	// Assert
	const toolbar = await screen.findByRole("toolbar", { name: "Selected" });
	await waitFor(() => expect(toolbar).toHaveStyle({ maxWidth: "968px" }));
	expect(toolbar.style.overflowX).toBe("");
	expect(
		within(toolbar)
			.getByRole("button", { name: "Export" })
			.closest('[data-slot="scroll-area"]'),
	).not.toBeNull();
});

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
	).toEqual(["Edit", "Duplicate", "Export", "Delete", "Clear selection"]);
	expect(bar().getByRole("button", { name: "Edit" })).toBeDisabled();
});

test("Edit in the selection bar opens the edit panel for the one ticked row", async () => {
	// Arrange
	await open();
	await tick("Z2 wind");

	// Act
	await userEvent.click(bar().getByRole("button", { name: "Edit" }));

	// Assert
	expect(
		await screen.findByRole("form", { name: "Edit Z2 wind" }),
	).toBeVisible();
});

test("in Full view, the first Escape clears the ticks and the second leaves Full view", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	await tick("Z1 gas");
	await tick("Z2 wind");
	const full = () =>
		screen.queryByRole("dialog", { name: "Generators, full view" });

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	await waitFor(() => expect(noBar()).toBeNull());
	expect(full()).toBeVisible();

	// Act
	await userEvent.keyboard("{Escape}");

	// Assert
	expect(full()).toBeNull();
});

test("in Full view, the right-click menu, the Columns list and the type list open inside it", async () => {
	// Arrange
	await open();
	await userEvent.click(screen.getByRole("button", { name: "Full view" }));
	const full = screen.getByRole("dialog", { name: "Generators, full view" });

	// Act
	const menu = await rightClick("Z2 wind", "p_nom");

	// Assert
	expect(full).toContainElement(menu.getByRole("menuitem", { name: "Edit…" }));

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(screen.getByRole("button", { name: /^Columns/ }));

	// Assert
	expect(full).toContainElement(
		await screen.findByRole("searchbox", { name: "Search columns" }),
	);

	// Act
	await userEvent.keyboard("{Escape}");
	await userEvent.click(
		within(full).getByRole("button", { name: /^Generators/ }),
	);

	// Assert
	expect(full).toContainElement(await screen.findByRole("menu"));
});

test("the tick box is a pinned column of its own, apart from the name cell", async () => {
	// Arrange
	await open();

	// Act
	const box = screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas"));

	// Assert
	expect(box.closest(".ag-cell")?.getAttribute("col-id")).toBe(
		"ag-Grid-SelectionColumn",
	);
	expect(
		document.querySelector(
			'.ag-grid-pinned-left-cells [col-id="ag-Grid-SelectionColumn"]',
		),
	).not.toBeNull();
	expect(
		document.querySelector('.ag-grid-pinned-left-cells [col-id="name"]'),
	).not.toBeNull();
	expect(cell("Z1 gas", "name")).not.toContainElement(box);
});

const ticked = (row: string, column: string) =>
	cell(row, column).classList.contains("data-grid-ticked");

test("a ticked row tints its name cell and no other", async () => {
	// Arrange
	await open();

	// Act
	await tick("Z2 wind");

	// Assert
	await waitFor(() => expect(ticked("Z2 wind", "name")).toBe(true));
	expect(ticked("Z2 wind", "carrier")).toBe(false);
	expect(ticked("Z2 wind", "p_nom")).toBe(false);
	expect(ticked("Z1 gas", "name")).toBe(false);

	// Act
	await tick("Z2 wind");

	// Assert
	await waitFor(() => expect(ticked("Z2 wind", "name")).toBe(false));
});

test("a tick on a row the draft deletes is not counted, and brings up no bar alone", async () => {
	// Arrange
	deleted("Z2 wind");
	await open();

	// Act
	await tick("Z1 gas");

	// Assert
	expect(bar().getByRole("button", { name: "Duplicate" })).toBeEnabled();
	expect(bar().getByRole("button", { name: "Delete" })).toBeEnabled();
	expect(bar().getByRole("button", { name: "Export" })).toBeEnabled();

	// Act
	await tick("Z2 wind");

	// Assert
	expect(bar().getByText("1 selected")).toBeVisible();

	// Act
	await tick("Z1 gas");

	// Assert
	expect(noBar()).toBeNull();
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

test("Clear selection hands focus to the grid, so range keys still reach it", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await tick("Z1 gas");
	await user.click(bar().getByRole("button", { name: "Clear selection" }));

	// Act
	await waitFor(() => expect(noBar()).toBeNull());

	// Assert
	expect(document.activeElement?.closest("[role=grid]")).not.toBeNull();
});

test("the grid's card keeps its size while the bar is up", async () => {
	// Arrange
	await open();
	const card = () =>
		screen.getByRole("heading", { level: 1 }).closest('[data-slot="card"]');
	const before = card()?.className;

	// Act
	await tick("Z1 gas");

	// Assert
	expect(bar().getByText("1 selected")).toBeVisible();
	expect(card()?.className).toBe(before);
});

test("Clear selection also unticks the rows a filter hides", async () => {
	// Arrange
	await open();
	await tick("Z1 gas");
	await tick("Z3 solar");
	await filter("solar");
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());

	// Act
	await userEvent.click(bar().getByRole("button", { name: "Clear selection" }));
	await filter("");

	// Assert
	await waitFor(() => expect(cell("Z1 gas", "name")).toBeVisible());
	expect(noBar()).toBeNull();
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
	const input = await screen.findByRole("textbox", {
		name: "P nom of Z3 solar",
	});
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

test("a filter counts only the ticked rows it shows, and clearing it brings the rest back", async () => {
	// Arrange
	await open();
	await tick("Z1 gas");
	await tick("Z3 solar");

	// Act
	await filter("solar");

	// Assert
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());
	await filter("");
	await waitFor(() => expect(bar().getByText("2 selected")).toBeVisible());
});

test("a filter that hides every ticked row puts the bar away", async () => {
	// Arrange
	await open();
	await tick("Z1 gas");
	await tick("Z3 solar");

	// Act
	await filter("wind");

	// Assert
	await waitFor(() => expectGoneOrHidden("Z1 gas", "name"));
	expect(noBar()).toBeNull();
});

test("a sort keeps the ticks", async () => {
	// Arrange
	await open();
	await tick("Z2 wind");

	// Act
	const header = await screen.findByRole("columnheader", {
		name: /^p_nom\b/,
	});
	await userEvent.click(within(header).getByText("p_nom"));

	// Assert
	await waitFor(() => expect(header).toHaveAttribute("aria-sort", "ascending"));
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z2 wind")),
	).toBeChecked();
	expect(bar().getByText("1 selected")).toBeVisible();
});

test("a refresh to a new version keeps the grid, its ticks and the bar while its series are read", async () => {
	// Arrange
	const { queryClient } = await open();
	await tick("Z1 gas");
	server.use(
		getListComponentsMockHandler({
			version_id: "v8",
			items: GENERATORS,
			total: GENERATORS.length,
			limit: null,
			offset: 0,
		}),
		getGetNetworkSeriesIndexMockHandler(async () => {
			await delay("infinite");
			return { version_id: "v8", series: {} };
		}),
	);

	// Act
	await act(async () => {
		void queryClient.invalidateQueries();
	});

	// Assert
	expect(screen.getByTestId(gridTestId.cell("Z1 gas", "name"))).toBeVisible();
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
	).toBeChecked();
	expect(bar().getByText("1 selected")).toBeVisible();
});

test("a refresh keeps a ticked row a filter hides", async () => {
	// Arrange
	const { queryClient } = await open();
	await tick("Z1 gas");
	await tick("Z3 solar");
	await filter("solar");
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());

	// Act
	await refreshTo(queryClient, [
		generator("Z1 gas", 1600),
		generator("Z2 wind", 900),
		generator("Z3 solar", 301),
	]);
	await waitFor(() =>
		expect(cell("Z3 solar", "p_nom")).toHaveTextContent("301"),
	);
	await filter("");

	// Assert
	await waitFor(() => expect(bar().getByText("2 selected")).toBeVisible());
});

describe("Export selected", () => {
	const downloads = captureDownloads();

	test("downloads the ticked rows alone, and says how many", async () => {
		// Arrange
		await open();
		await tick("Z1 gas");
		await tick("Z3 solar");

		// Act
		await userEvent.click(bar().getByRole("button", { name: "Export" }));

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

	test("a reader downloads the ticked rows, from a bar with nothing else but Clear", async () => {
		// Arrange
		holdElsewhere("conductor.draft/gb/zonal");
		await open();
		await screen.findByText("Editing in another tab");
		await tick("Z1 gas");

		// Act
		await userEvent.click(bar().getByRole("button", { name: "Export" }));

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(
			bar()
				.getAllByRole("button")
				.map((each) => each.textContent || each.getAttribute("aria-label")),
		).toEqual(["Export", "Clear selection"]);
	});

	test("sends results_exported for the ticked rows, once", async () => {
		// Arrange
		const track = startUserpilot();
		await open();
		await tick("Z1 gas");
		await tick("Z3 solar");

		// Act
		await userEvent.click(bar().getByRole("button", { name: "Export" }));

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
		expect(track.mock.calls).toEqual([
			["results_exported", { what: "grid_selection", table: "generator" }],
		]);
	});

	test("puts its toast above the selection bar", async () => {
		// Arrange
		await open();
		await tick("Z1 gas");

		// Act
		await userEvent.click(bar().getByRole("button", { name: "Export" }));

		// Assert
		expect(
			await screen.findByText("Exported 1 selected row as CSV"),
		).toBeVisible();
		const viewport = document.querySelector('[data-slot="toast-viewport"]');
		expect(document.querySelector('[data-slot="selection-bar"]')).toBe(
			screen.getByRole("toolbar", { name: "Selected" }),
		);
		expect(viewport?.className).toContain(
			"body:has([data-slot=selection-bar])",
		);
		expect(viewport?.className).not.toContain("[role=toolbar]");
	});

	test("leaves out a ticked row the filter hides", async () => {
		// Arrange
		await open();
		await tick("Z1 gas");
		await tick("Z3 solar");
		await filter("solar");
		await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());

		// Act
		await userEvent.click(bar().getByRole("button", { name: "Export" }));

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","carrier","p_nom"',
			'"Z3 solar","gas","300"',
		]);
		expect(
			await screen.findByText("Exported 1 selected row as CSV"),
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
		expect(item).not.toHaveAttribute("aria-disabled", "true");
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

	test("counts only the ticked rows the filter shows", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await tick("Z1 gas");
		await tick("Z2 wind");
		await filter("wind");
		await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());
		await user.click(cell("Z2 wind", "p_nom"));

		// Act
		const menu = await rightClick("Z2 wind", "p_nom");

		// Assert
		expect(
			menu.getByRole("menuitem", { name: "Delete 1 generator" }),
		).toBeVisible();
	});

	test("takes the ticks over the range before leaving out deleted rows", async () => {
		// Arrange
		deleted("Z3 solar");
		const user = userEvent.setup();
		await open();
		await tick("Z3 solar");
		await user.click(cell("Z1 gas", "p_nom"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick("Z2 wind", "p_nom");

		// Assert
		expect(
			menu.getByRole("menuitem", { name: /^Copy(?! with)/ }),
		).toBeVisible();
		expect(menu.queryByRole("menuitem", { name: /^Delete/ })).toBeNull();
	});

	test("is not offered when every row it would count is already deleted", async () => {
		// Arrange
		deleted("Z2 wind");
		const user = userEvent.setup();
		await open();
		await user.click(cell("Z2 wind", "p_nom"));

		// Act
		const menu = await rightClick("Z2 wind", "p_nom");

		// Assert
		expect(
			menu.getByRole("menuitem", { name: /^Copy(?! with)/ }),
		).toBeVisible();
		expect(menu.queryByRole("menuitem", { name: /^Delete/ })).toBeNull();
	});

	test("counts the range again once a refresh removes the only ticked row", async () => {
		// Arrange
		const user = userEvent.setup();
		const { queryClient } = await open();
		await tick("Z1 gas");
		await refreshTo(
			queryClient,
			GENERATORS.filter((each) => each.name !== "Z1 gas"),
		);
		await waitFor(() => {
			expect(
				screen.queryByTestId(gridTestId.cell("Z1 gas", "name")),
			).toBeNull();
			expect(cell("Z2 wind", "name")).toBeVisible();
		});
		await user.click(cell("Z2 wind", "p_nom"));
		await user.keyboard("{Shift>}{ArrowDown}{/Shift}");

		// Act
		const menu = await rightClick("Z2 wind", "p_nom");

		// Assert
		expect(
			menu.getByRole("menuitem", { name: "Delete 2 generators" }),
		).toBeVisible();
	});

	test("is not offered while every ticked row is hidden, rather than counting the range", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await tick("Z1 gas");
		await tick("Z3 solar");
		await filter("wind");
		await waitFor(() => expectGoneOrHidden("Z1 gas", "name"));
		await user.click(cell("Z2 wind", "p_nom"));

		// Act
		const menu = await rightClick("Z2 wind", "p_nom");

		// Assert
		expect(
			menu.getByRole("menuitem", { name: /^Copy(?! with)/ }),
		).toBeVisible();
		expect(menu.queryByRole("menuitem", { name: /^Delete/ })).toBeNull();
	});

	describe("for a type it has no word for", () => {
		const widget = (name: string) =>
			({ component_type: "PowerWidget", name, p_nom: 1 }) as ComponentBody;

		beforeEach(() => {
			arrange({
				types: [...PYPSA, type("widgets", "PowerWidget", GRID, 200, "always")],
				fields: { widgets: FIELDS },
				rows: { widgets: [widget("W1"), widget("W2")] },
			});
		});

		async function openWidgets() {
			const rendered = await renderWithRouter({
				initialLocation: `${NETWORK}/components/widgets`,
			});
			await screen.findByTestId(gridTestId.cell("W1", "name"));
			return rendered;
		}

		test("names one by its component type", async () => {
			// Arrange
			const user = userEvent.setup();
			await openWidgets();
			await user.click(cell("W1", "p_nom"));

			// Act
			const menu = await rightClick("W1", "p_nom");

			// Assert
			expect(
				menu.getByRole("menuitem", { name: "Delete 1 power widget" }),
			).toBeVisible();
		});

		test("is offered, disabled, while the type list is read again", async () => {
			// Arrange
			const user = userEvent.setup();
			const { queryClient } = await openWidgets();
			server.use(
				getListFrameworkComponentTypesMockHandler(async () => {
					await delay("infinite");
					return { items: [], total: 0, limit: 200, offset: 0 };
				}),
			);
			await act(async () => {
				void queryClient.resetQueries({
					queryKey: getListFrameworkComponentTypesQueryKey("pypsa"),
				});
			});
			await user.click(cell("W1", "p_nom"));

			// Act
			const menu = await rightClick("W1", "p_nom");

			// Assert
			expect(
				menu.getByRole("menuitem", { name: /^Copy(?! with)/ }),
			).toBeVisible();
			expect(
				menu.getByRole("menuitem", { name: "Set selected cells…" }),
			).toBeVisible();
			expect(
				menu.getByRole("menuitem", { name: "Delete 1 power widget" }),
			).toHaveAttribute("aria-disabled", "true");
		});
	});

	test("names one component neutrally when the type and its rows say nothing", async () => {
		// Arrange
		const user = userEvent.setup();
		const bare = (name: string) =>
			({ component_type: "", name, p_nom: 1 }) as ComponentBody;
		arrange({
			types: [...PYPSA, type("widgets", "PowerWidget", GRID, 200, "always")],
			fields: { widgets: FIELDS },
			rows: { widgets: [bare("W1"), bare("W2")] },
		});
		const rendered = await renderWithRouter({
			initialLocation: `${NETWORK}/components/widgets`,
		});
		await screen.findByTestId(gridTestId.cell("W1", "name"));
		server.use(
			getListFrameworkComponentTypesMockHandler(async () => {
				await delay("infinite");
				return { items: [], total: 0, limit: 200, offset: 0 };
			}),
		);
		await act(async () => {
			void rendered.queryClient.resetQueries({
				queryKey: getListFrameworkComponentTypesQueryKey("pypsa"),
			});
		});
		await user.click(cell("W1", "p_nom"));

		// Act
		const menu = await rightClick("W1", "p_nom");

		// Assert
		expect(
			menu.getByRole("menuitem", { name: "Delete 1 component" }),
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

const EDITING: EditScope = {
	key: "scope",
	project: "gb",
	name: "zonal",
	framework: "pypsa",
	base: "v7",
	type: "generators",
	tokens: new Map(),
	fields: FIELDS,
	edit: () => {},
	revert: () => {},
	editCells: () => ({ undo: undefined }),
	importRows: () => undefined,
	revertCells: () => {},
	revertible: () => false,
	retry: () => {},
	rename: () => {},
	namesInUse: () => new Set(),
	nameOf: (text: string) => text.trim(),
	nameProblem: () => undefined,
	nameKey: (text: string) => text.trim(),
	editable: () => true,
	coloursInUse: () => new Set(),
	addRow: () => undefined,
	addComponents: async () => "stored",
	applyEdit: async () => "dropped" as const,
};

function Held({
	rows,
	first,
	frozen = false,
}: {
	rows: DraftRow[];
	first: string[];
	frozen?: boolean;
}) {
	const [held, setHeld] = useState(first);
	return (
		<>
			<output aria-label="ticks">{held.join(",")}</output>
			<ComponentGrid
				type="generators"
				label="Generators"
				fields={FIELDS}
				visible={new Set(["carrier", "p_nom"])}
				rows={rows}
				series={{}}
				outputs={{}}
				quickFilter=""
				noRows={null}
				onShownChange={() => {}}
				editing={EDITING}
				ticked={held}
				onTickedChange={(keys) => {
					if (!frozen) setHeld(keys);
				}}
				noun={{ one: "generator", other: "generators" }}
			/>
		</>
	);
}

describe("the grid", () => {
	const row = (name: string): DraftRow => ({
		key: name,
		body: generator(name, 1),
		changed: [],
	});

	const ROWS = GENERATORS.map(({ name }) => row(name));

	function grid(
		quickFilter: string,
		onShownTickedChange: (keys: string[]) => void,
	) {
		return (
			<ComponentGrid
				type="generators"
				label="Generators"
				fields={FIELDS}
				visible={new Set(["carrier", "p_nom"])}
				rows={ROWS}
				series={{}}
				outputs={{}}
				quickFilter={quickFilter}
				noRows={null}
				onShownChange={() => {}}
				editing={EDITING}
				ticked={["Z3 solar"]}
				onTickedChange={() => {}}
				onShownTickedChange={onShownTickedChange}
				noun={{ one: "generator", other: "generators" }}
			/>
		);
	}

	test("says nothing of the shown ticks when a filter leaves them as they were", async () => {
		// Arrange
		const shownTicked = vi.fn();
		const { rerender } = renderWithQuery(grid("", shownTicked));
		await waitFor(() =>
			expect(shownTicked).toHaveBeenLastCalledWith(["Z3 solar"]),
		);
		const calls = shownTicked.mock.calls.length;

		// Act
		rerender(grid("so", shownTicked));
		await waitFor(() => expectGoneOrHidden("Z1 gas", "name"));

		// Assert
		expect(shownTicked).toHaveBeenCalledTimes(calls);
	});

	const checkbox = (name: string) =>
		screen.getByTestId(gridTestId.selectionColumnCheckbox(name));

	test("ticks a row the grid is first given", async () => {
		// Act
		renderWithQuery(<Held rows={ROWS} first={["Z3 solar"]} />);

		// Assert
		await waitFor(() => expect(checkbox("Z3 solar")).toBeChecked());
		expect(checkbox("Z1 gas")).not.toBeChecked();
	});

	test("keeps a tick clicked before the ticks it was given catch up with a row update", async () => {
		// Arrange
		const rows = [row("Z1 gas"), row("Z2 wind")];
		const { rerender } = renderWithQuery(
			<Held rows={rows} first={[]} frozen />,
		);
		await waitFor(() => expect(checkbox("Z1 gas")).toBeInTheDocument());
		await userEvent.click(checkbox("Z1 gas"));
		await waitFor(() => expect(checkbox("Z1 gas")).toBeChecked());

		// Act
		rerender(
			<Held
				rows={rows.map((each) => ({
					...each,
					body: { ...each.body, p_nom: 2 } as ComponentBody,
				}))}
				first={[]}
				frozen
			/>,
		);

		// Assert
		await waitFor(() =>
			expect(cell("Z2 wind", "p_nom")).toHaveTextContent("2"),
		);
		expect(checkbox("Z1 gas")).toBeChecked();
	});

	test("keeps the tick on a created row its rename gives another name", async () => {
		// Arrange
		const created = (name: string): DraftRow => ({
			...row(name),
			id: "stable-id",
			status: "created",
		});
		const { rerender } = renderWithQuery(
			<Held rows={[created("New 1"), row("Z1 gas")]} first={[]} />,
		);
		await waitFor(() => expect(checkbox("New 1")).toBeInTheDocument());
		await userEvent.click(checkbox("New 1"));
		await waitFor(() => expect(checkbox("New 1")).toBeChecked());

		// Act
		rerender(<Held rows={[created("New 2"), row("Z1 gas")]} first={[]} />);

		// Assert
		await waitFor(() => expect(checkbox("New 2")).toBeChecked());
		expect(screen.getByLabelText("ticks")).toHaveTextContent("stable-id");
		expect(screen.getByLabelText("ticks")).not.toHaveTextContent("New");
	});
});

test("a tick on a row the draft created stays on it once the save lands", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z4 hydro",
				id: "4a7e1c5e-0000-4000-8000-000000000001",
				body: { component_type: "Generator", name: "Z4 hydro", p_nom: 5 },
			},
		],
		series: {},
	});
	const { queryClient } = await open();
	await screen.findByTestId(gridTestId.cell("Z4 hydro", "name"));
	await tick("Z4 hydro");
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());

	// Act
	await refreshTo(queryClient, [...GENERATORS, generator("Z4 hydro", 5)]);
	await act(async () => delay(300));
	await act(async () => {
		const saved = readDraftRecord("gb", "zonal");
		if (saved !== undefined) await clearSaved("gb", "zonal", saved);
	});

	await waitFor(() => expect(cell("Z4 hydro", "p_nom")).toHaveTextContent("5"));
	await act(async () => delay(300));

	// Assert
	expect(bar().getByText("1 selected")).toBeVisible();
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z4 hydro")),
	).toBeChecked();
});

test("a tick on a row the draft created waits for the refetch when the draft clears first", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z4 hydro",
				id: "4a7e1c5e-0000-4000-8000-000000000001",
				body: { component_type: "Generator", name: "Z4 hydro", p_nom: 5 },
			},
		],
		series: {},
	});
	const { queryClient } = await open();
	await screen.findByTestId(gridTestId.cell("Z4 hydro", "name"));
	await tick("Z4 hydro");
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());

	// Act
	await act(async () => {
		const saved = readDraftRecord("gb", "zonal");
		if (saved !== undefined) await clearSaved("gb", "zonal", saved);
	});
	await act(async () => delay(300));
	await refreshTo(queryClient, [...GENERATORS, generator("Z4 hydro", 5)]);
	await waitFor(() => expect(cell("Z4 hydro", "p_nom")).toHaveTextContent("5"));
	await act(async () => delay(300));

	// Assert
	expect(bar().getByText("1 selected")).toBeVisible();
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z4 hydro")),
	).toBeChecked();
});

test("a tick on a saved row stays on it once the save of its rename lands", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { name: "Z1 hydro" },
				before: { name: "Z1 gas" },
			},
		],
		series: {},
	});
	const { queryClient } = await open();
	await tick("Z1 gas");
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());

	// Act
	await refreshTo(queryClient, [
		generator("Z1 hydro", 1600),
		...GENERATORS.slice(1),
	]);
	await act(async () => delay(300));
	await act(async () => {
		const saved = readDraftRecord("gb", "zonal");
		if (saved !== undefined) await clearSaved("gb", "zonal", saved);
	});
	await waitFor(() =>
		expect(cell("Z1 hydro", "p_nom")).toHaveTextContent("1,600"),
	);
	await act(async () => delay(300));

	// Assert
	expect(bar().getByText("1 selected")).toBeVisible();
	expect(
		screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 hydro")),
	).toBeChecked();
});

test("Clear selection during the refetch gap leaves the created row unticked when the rows land", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z4 hydro",
				id: "4a7e1c5e-0000-4000-8000-000000000001",
				body: { component_type: "Generator", name: "Z4 hydro", p_nom: 5 },
			},
		],
		series: {},
	});
	const { queryClient } = await open();
	await screen.findByTestId(gridTestId.cell("Z4 hydro", "name"));
	await tick("Z4 hydro");
	await tick("Z1 gas");
	await waitFor(() => expect(bar().getByText("2 selected")).toBeVisible());
	await act(async () => {
		const saved = readDraftRecord("gb", "zonal");
		if (saved !== undefined) await clearSaved("gb", "zonal", saved);
	});
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());

	// Act
	await userEvent.click(bar().getByRole("button", { name: "Clear selection" }));
	await refreshTo(queryClient, [...GENERATORS, generator("Z4 hydro", 5)]);
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	await act(async () => delay(1000));

	// Assert
	expect(noBar()).toBeNull();
	expect(screen.queryAllByRole("checkbox", { checked: true })).toEqual([]);
});

test("a tick on a created row with no id waits for the refetch when the draft clears first", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z4 hydro",
				body: { component_type: "Generator", name: "Z4 hydro", p_nom: 5 },
			},
		],
		series: {},
	});
	const { queryClient } = await open();
	await screen.findByTestId(gridTestId.cell("Z4 hydro", "name"));
	await tick("Z4 hydro");
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());

	// Act
	await act(async () => {
		const saved = readDraftRecord("gb", "zonal");
		if (saved !== undefined) await clearSaved("gb", "zonal", saved);
	});
	await act(async () => delay(300));
	await refreshTo(queryClient, [...GENERATORS, generator("Z4 hydro", 5)]);

	// Assert
	await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());
});

describe("Space", () => {
	test("on a value cell ticks nothing", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		await user.click(cell("Z1 gas", "p_nom"));
		let prevented = false;
		const watch = (event: KeyboardEvent) => {
			prevented = event.defaultPrevented;
		};
		document.addEventListener("keydown", watch);

		// Act
		await user.keyboard(" ");
		document.removeEventListener("keydown", watch);

		// Assert
		expect(prevented).toBe(true);
		expect(noBar()).toBeNull();
		expect(
			screen.getByTestId(gridTestId.selectionColumnCheckbox("Z1 gas")),
		).not.toBeChecked();
	});

	test("on the tick cell ticks the row", async () => {
		// Arrange
		const user = userEvent.setup();
		await open();
		const box = screen.getByTestId(
			gridTestId.selectionColumnCheckbox("Z1 gas"),
		);
		await user.click(box.closest(".ag-cell") as HTMLElement);
		expect(noBar()).toBeNull();

		// Act
		await user.keyboard(" ");

		// Assert
		await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());
	});

	test("on the tick cell under Ctrl+A ticks the row and writes no cell", async () => {
		// Arrange
		arrange({
			fields: {
				generators: [
					...FIELDS,
					field("p_nom_extendable", {
						value_type: "bool",
						default: false,
						rank: 3,
					}),
				],
			},
			rows: { generators: GENERATORS },
			versionRows: { generators: GENERATORS },
		});
		const user = userEvent.setup();
		await open();
		const box = screen.getByTestId(
			gridTestId.selectionColumnCheckbox("Z1 gas"),
		);
		await user.click(box.closest(".ag-cell") as HTMLElement);
		await user.keyboard("{Control>}a{/Control}");

		// Act
		await user.keyboard(" ");

		// Assert
		await waitFor(() => expect(bar().getByText("1 selected")).toBeVisible());
		await act(async () => delay(300));
		expect(readDraftRecord("gb", "zonal")?.entries ?? []).toEqual([]);
	});
});

test("Clear selection focuses a value cell, so Shift+Arrow starts a range", async () => {
	// Arrange
	const user = userEvent.setup();
	await open();
	await tick("Z2 wind");
	await user.click(bar().getByRole("button", { name: "Clear selection" }));
	await waitFor(() => expect(noBar()).toBeNull());

	// Act
	await waitFor(() =>
		expect(document.activeElement?.getAttribute("col-id")).not.toBe(
			"ag-Grid-SelectionColumn",
		),
	);
	await user.keyboard("{Shift>}{ArrowRight}{/Shift}");

	// Assert
	expect(
		document.activeElement?.closest(".ag-row")?.getAttribute("row-id"),
	).toBe("Z2 wind");
	expect(document.querySelectorAll(".data-grid-range").length).toBe(2);
});
