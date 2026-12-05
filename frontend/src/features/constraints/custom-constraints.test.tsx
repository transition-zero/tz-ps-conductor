import type { Constraint } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkQueryKey } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { getGetFrameworkComponentTypeMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { HttpResponse } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const LONG =
	'sum(Link[carrier="battery charger"].p_nom) == 0.95 * sum(Link[carrier="battery discharger"].p_nom)';

const CONSTRAINTS: Constraint[] = [
	{
		name: "wind_share",
		expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
		description: "At least 40% of demand from wind",
	},
	{
		name: "battery_ratio",
		expression: LONG,
		description: "Charger sized to the discharger, less losses",
	},
	{
		name: "gas_per_zone",
		expression: 'Generator[carrier="gas"].p_nom <= 2000',
	},
];

const PAGE = `${NETWORK}/components/custom_constraints`;

beforeEach(() => {
	arrange({ supportsConstraints: true, constraints: CONSTRAINTS });
});

function typeList() {
	return within(screen.getByRole("navigation", { name: "Component types" }));
}

function listed() {
	return typeList()
		.getAllByRole("link")
		.map((link) => link.textContent);
}

// In the order the grid shows them, which a sort changes without moving the rows' DOM.
function shownNames() {
	const at = (cell: HTMLElement) =>
		Number(cell.closest("[role=row]")?.getAttribute("aria-rowindex"));
	return screen
		.queryAllByRole("gridcell")
		.filter((cell) => cell.getAttribute("col-id") === "name")
		.sort((a, b) => at(a) - at(b))
		.map((cell) => cell.textContent);
}

function cell(row: string, column: string) {
	return screen.getByTestId(gridTestId.cell(row, column));
}

async function open(path = PAGE) {
	const rendered = await renderWithRouter({ initialLocation: path });
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
	return rendered;
}

test("Custom constraints is listed after Global constraints, with its count", async () => {
	// Act
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });

	// Assert
	await typeList().findByRole("link", { name: /^Custom constraints/ });
	expect(listed().slice(-3)).toEqual([
		"Carriers6",
		"Global constraints0",
		"Custom constraints3",
	]);
});

test("with every type shown, Custom constraints still follows Global constraints", async () => {
	// Arrange
	await renderWithRouter({ initialLocation: `${NETWORK}/components/buses` });
	await typeList().findByRole("link", { name: /^Custom constraints/ });

	// Act
	await userEvent.click(
		typeList().getByRole("button", { name: "Show advanced types" }),
	);

	// Assert
	expect(listed().slice(-4)).toEqual([
		"Carriers6",
		"Global constraints0",
		"Custom constraints3",
		"Shapes0",
	]);
});

test("a framework that takes no custom constraints lists no entry", async () => {
	// Arrange
	arrange({ supportsConstraints: false, constraints: CONSTRAINTS });

	// Act
	const { queryClient } = await renderWithRouter({
		initialLocation: `${NETWORK}/components/buses`,
	});

	// Assert
	await waitFor(() =>
		expect(
			queryClient.getQueryData(getGetFrameworkQueryKey("pypsa")),
		).toBeDefined(),
	);
	await screen.findByRole("heading", { level: 1, name: "Buses" });
	expect(listed().at(-1)).toBe("Global constraints0");
});

test("a framework that takes no custom constraints shows Page not found for theirs", async () => {
	// Arrange
	arrange({ supportsConstraints: false, constraints: CONSTRAINTS });

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("heading", { name: "Page not found" }),
	).toBeVisible();
});

test("the grid lists each constraint's name, expression and description, the heading its count", async () => {
	// Act
	await open();

	// Assert
	expect(
		screen.getByRole("heading", { level: 1, name: "Custom constraints" }),
	).toHaveTextContent("Custom constraints3");
	expect(shownNames()).toEqual(["wind_share", "battery_ratio", "gas_per_zone"]);
	expect(cell("battery_ratio", "expression")).toHaveTextContent(LONG);
	expect(cell("battery_ratio", "description")).toHaveTextContent(
		"Charger sized to the discharger, less losses",
	);
	expect(cell("gas_per_zone", "description")).toHaveTextContent("—");
});

test("a long expression keeps its row one line high, and a hover shows it whole", async () => {
	// Arrange
	await open();
	const shown = cell("battery_ratio", "expression").querySelector(
		"[data-slot=tooltip-trigger]",
	) as HTMLElement;
	expect(shown).toHaveTextContent(LONG);
	expect(shown).toHaveClass("truncate");
	expect(
		within(cell("battery_ratio", "description")).getByText(
			"Charger sized to the discharger, less losses",
		),
	).toHaveClass("truncate");

	// Act
	await userEvent.hover(shown);

	// Assert
	await waitFor(() =>
		expect(
			document.querySelector("[data-slot=tooltip-content]"),
		).toHaveTextContent(LONG),
	);
	expect(document.querySelector("[data-slot=tooltip-content]")).toHaveClass(
		"whitespace-pre-wrap",
	);
});

test("Filter rows narrows the list to the constraints whose text holds it", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.type(
		screen.getByRole("searchbox", { name: "Filter rows" }),
		"battery",
	);

	// Assert
	await waitFor(() => expect(shownNames()).toEqual(["battery_ratio"]));
});

test("a click on name sorts the list by name", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		await within(screen.getByTestId(gridTestId.headerCell("name"))).findByText(
			"name",
		),
	);

	// Assert
	await waitFor(() =>
		expect(shownNames()).toEqual([
			"battery_ratio",
			"gas_per_zone",
			"wind_share",
		]),
	);
});

describe("Export", () => {
	const downloads = captureDownloads();

	async function exportAll() {
		await userEvent.click(screen.getByRole("button", { name: "Export" }));
	}

	test("is a button that writes every column, with no menu to choose from", async () => {
		// Arrange
		await open();

		// Act
		await userEvent.click(screen.getByRole("button", { name: "Export" }));

		// Assert
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect((await downloads[0]?.text)?.split(/\r?\n/)[0]).toBe(
			'"name","expression","value","slack","dual","binding","description"',
		);
	});

	test("writes the rows shown as CSV, each column by its key", async () => {
		// Arrange
		await open();
		await userEvent.type(
			screen.getByRole("searchbox", { name: "Filter rows" }),
			"_share",
		);
		await waitFor(() => expect(shownNames()).toEqual(["wind_share"]));

		// Act
		await exportAll();

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		expect(await screen.findByText("Exported 1 row as CSV")).toBeVisible();
		expect(downloads[0]?.fileName).toBe("custom_constraints-filtered.csv");
		expect((await downloads[0]?.text)?.split(/\r?\n/)).toEqual([
			'"name","expression","value","slack","dual","binding","description"',
			'"wind_share","sum(Generator[carrier=""wind""].p) >= 0.4 * sum(Load.p_set)","","","","","At least 40% of demand from wind"',
		]);
	});

	test("sends results_exported for the constraints, with no table", async () => {
		// Arrange
		const track = startUserpilot();
		await open();

		// Act
		await exportAll();

		// Assert
		await waitFor(() => expect(downloads).toHaveLength(1));
		await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
		expect(track.mock.calls).toEqual([
			["results_exported", { what: "constraints" }],
		]);
	});
});

describe("the panel", () => {
	test("a double-click on an expression of an earlier version opens it read-only, with At the cursor and no check", async () => {
		// Arrange
		await open(`${NETWORK}/versions/v3/components/custom_constraints`);

		// Act
		fireEvent.doubleClick(cell("battery_ratio", "expression"));

		// Assert
		const opened = await screen.findByRole("region", {
			name: /^battery_ratio/,
		});
		expect(within(opened).getByLabelText("Name")).toHaveValue("battery_ratio");
		expect(within(opened).getByLabelText("Name")).toHaveAttribute("readonly");
		const expression = within(opened).getByLabelText("Expression");
		expect(expression).toHaveValue(LONG);
		expect(expression).toHaveAttribute("readonly");
		expect(within(opened).getByLabelText("Description")).toHaveValue(
			"Charger sized to the discharger, less losses",
		);
		expect(within(opened).getByLabelText("Description")).toHaveAttribute(
			"readonly",
		);
		await userEvent.click(expression);
		await userEvent.keyboard("{Home}{ArrowRight>6/}");
		expect(
			await within(opened).findByRole("region", { name: "At the cursor" }),
		).toBeVisible();
		expect(within(opened).queryByText("Checks out")).not.toBeInTheDocument();
		expect(
			within(opened).queryByRole("region", { name: "Matches" }),
		).not.toBeInTheDocument();
		expect(
			within(opened).queryByRole("button", { name: "Apply to draft" }),
		).not.toBeInTheDocument();
	});

	test("Enter on an expression opens it with focus on the expression, and Escape puts it away and focus back", async () => {
		// Arrange
		await open(`${NETWORK}/versions/v3/components/custom_constraints`);
		cell("battery_ratio", "expression").focus();

		// Act
		await userEvent.keyboard("{Enter}");

		// Assert
		const opened = await screen.findByRole("region", {
			name: /^battery_ratio/,
		});
		await waitFor(() =>
			expect(within(opened).getByLabelText("Expression")).toHaveFocus(),
		);
		await userEvent.keyboard("{Escape}");
		expect(
			screen.queryByRole("region", { name: /^battery_ratio/ }),
		).not.toBeInTheDocument();
		await waitFor(() =>
			expect(cell("battery_ratio", "expression")).toHaveFocus(),
		);
	});

	test("Close puts the panel away and focus back on the cell it opened from", async () => {
		// Arrange
		await open(`${NETWORK}/versions/v3/components/custom_constraints`);
		fireEvent.doubleClick(cell("gas_per_zone", "expression"));
		await screen.findByRole("region", { name: /^gas_per_zone/ });

		// Act
		await userEvent.click(
			within(screen.getByRole("region", { name: /^gas_per_zone/ })).getByRole(
				"button",
				{ name: "Close" },
			),
		);

		// Assert
		expect(
			screen.queryByRole("region", { name: /^gas_per_zone/ }),
		).not.toBeInTheDocument();
		await waitFor(() =>
			expect(cell("gas_per_zone", "expression")).toHaveFocus(),
		);
	});

	test("closing the panel while a filter hides its row leaves focus where the user puts it", async () => {
		// Arrange
		await open(`${NETWORK}/versions/v3/components/custom_constraints`);
		fireEvent.doubleClick(cell("battery_ratio", "expression"));
		const opened = await screen.findByRole("region", {
			name: /^battery_ratio/,
		});
		const filter = screen.getByRole("searchbox", { name: "Filter rows" });
		await userEvent.type(filter, "wind");
		await waitFor(() => expect(shownNames()).toEqual(["wind_share"]));
		await userEvent.click(
			within(opened).getByRole("button", { name: "Close" }),
		);

		// Act
		await userEvent.click(filter);
		await userEvent.clear(filter);

		// Assert
		await waitFor(() => expect(shownNames()).toHaveLength(3));
		expect(filter).toHaveFocus();
	});

	test("only the expression opens the panel: Enter or a double-click on a name opens nothing", async () => {
		// Arrange
		await open();

		// Act
		fireEvent.doubleClick(cell("battery_ratio", "name"));
		cell("battery_ratio", "name").focus();
		await userEvent.keyboard("{Enter}");

		// Assert
		expect(
			screen.queryByRole("region", { name: /^battery_ratio/ }),
		).not.toBeInTheDocument();
	});

	test("an earlier version shows its own constraints, and opens them read-only", async () => {
		// Arrange
		arrange({
			supportsConstraints: true,
			constraints: CONSTRAINTS,
			versionConstraints: [CONSTRAINTS[1] as Constraint],
		});
		await renderWithRouter({
			initialLocation: `${NETWORK}/versions/v3/components/custom_constraints`,
		});
		await screen.findByTestId(gridTestId.cell("battery_ratio", "name"));
		expect(shownNames()).toEqual(["battery_ratio"]);

		// Act
		fireEvent.doubleClick(cell("battery_ratio", "expression"));

		// Assert
		const opened = await screen.findByRole("region", {
			name: /^battery_ratio/,
		});
		const expression = within(opened).getByLabelText("Expression");
		expect(expression).toHaveAttribute("readonly");
		await userEvent.click(expression);
		await userEvent.keyboard("{Home}{ArrowRight>6/}");
		expect(
			await within(opened).findByRole("region", { name: "At the cursor" }),
		).toBeVisible();
		expect(within(opened).queryByText("Checks out")).not.toBeInTheDocument();
		expect(
			within(opened).queryByRole("region", { name: "Matches" }),
		).not.toBeInTheDocument();
		expect(
			within(opened).queryByRole("button", { name: "Apply to draft" }),
		).not.toBeInTheDocument();
	});
});

test("a network with no custom constraints shows its grid with only Add a row", async () => {
	// Arrange
	arrange({ supportsConstraints: true, constraints: [] });

	// Act
	await renderWithRouter({ initialLocation: PAGE });

	// Assert
	expect(
		await screen.findByRole("button", { name: "Add a row" }),
	).toBeVisible();
	expect(screen.queryByText("No custom constraints")).toBeNull();
	expect(
		screen.getByRole("heading", { level: 1, name: "Custom constraints" }),
	).toHaveTextContent("Custom constraints0");
});

test("the table is the shared grid's, with Filter rows, Full view, Export and Add, no Columns, and no type read from the server", async () => {
	// Arrange
	const described: string[] = [];
	server.use(
		getGetFrameworkComponentTypeMockHandler(({ params }) => {
			described.push(String(params.type));
			throw HttpResponse.json(
				{ type: "/problems/not-found", title: "Not found", status: 404 },
				{ status: 404 },
			);
		}),
	);

	// Act
	await open();

	// Assert
	expect(screen.getByRole("searchbox", { name: "Filter rows" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Full view" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Export" })).toBeVisible();
	expect(
		screen.getByRole("button", { name: "Add custom constraint" }),
	).toBeVisible();
	expect(screen.queryByRole("button", { name: /^Columns/ })).toBeNull();
	expect(described).not.toContain("custom_constraints");
});

test("Add offers no Import CSV… for custom constraints", async () => {
	// Arrange
	await open();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add custom constraints" }),
	);

	// Assert
	const menu = within(await screen.findByRole("menu"));
	expect(menu.getByRole("menuitem", { name: "Add a row" })).toBeVisible();
	expect(menu.getByRole("menuitem", { name: "Add in a panel…" })).toBeVisible();
	expect(menu.queryByRole("menuitem", { name: "Import CSV…" })).toBeNull();
});
