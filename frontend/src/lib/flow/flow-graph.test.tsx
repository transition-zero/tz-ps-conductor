import { expect, test } from "vitest";
import { renderWithQuery, screen, userEvent, within } from "#/test/render";
import { ThemeProvider } from "#/ui/components/theme-provider";
import { FlowGraph } from "./flow-graph";
import type { FlowItem, FlowLink } from "./flow-layout";

const ITEMS: FlowItem[] = [
	{
		kind: "box",
		id: "load",
		label: "Load (load)",
		title: "Load",
		aside: "load",
		lines: [{ name: "input", value: "base" }],
	},
	{
		kind: "group",
		id: "raise-loop",
		label: "Loop until (raise-loop)",
		title: "Loop until",
		aside: "raise-loop",
		columns: [
			[
				{ kind: "note", id: "start", label: "Loop input", title: "Loop input" },
				{
					kind: "box",
					id: "solve",
					label: "Solve (solve)",
					title: "Solve",
					description: "Solves the network.",
				},
				{ kind: "box", id: "raise", label: "Change (raise)", title: "Change" },
			],
		],
	},
];

const LINKS: FlowLink[] = [{ from: "start", to: "raise" }];

function renderGraph() {
	return renderWithQuery(
		<ThemeProvider>
			<FlowGraph label="raise-gas" items={ITEMS} links={LINKS} />
		</ThemeProvider>,
	);
}

test("a node shows its title, its aside and its lines", () => {
	// Arrange
	renderGraph();

	// Act
	const node = screen.getByRole("group", { name: "Load (load)" });

	// Assert
	expect(within(node).getByText("Load")).toBeVisible();
	expect(within(node).getByText("load")).toBeVisible();
	expect(within(node).getByText("input")).toBeVisible();
	expect(within(node).getByText("base")).toBeVisible();
});

test("a box's description shows while the pointer is on its title, and describes the node", async () => {
	// Arrange
	renderGraph();
	const solve = screen.getByRole("group", { name: "Solve (solve)" });
	expect(screen.queryByText("Solves the network.")).not.toBeInTheDocument();

	// Act
	await userEvent.hover(within(solve).getByText("Solve"));

	// Assert
	expect(await screen.findByText("Solves the network.")).toBeVisible();
	expect(solve).toHaveAccessibleDescription("Solves the network.");
});

test("the full text of a line's value shows while the pointer is on it", async () => {
	// Arrange
	renderGraph();
	const load = screen.getByRole("group", { name: "Load (load)" });
	const value = within(load).getByText("base");

	// Act
	await userEvent.hover(value);

	// Assert
	expect(value).toHaveAttribute("title", "base");
});

test("a group holds the nodes of its body", () => {
	// Arrange
	renderGraph();

	// Act
	const loop = screen.getByRole("group", { name: "Loop until (raise-loop)" });

	// Assert
	expect(within(loop).getByText("Loop until")).toBeVisible();
	expect(screen.getByRole("group", { name: "Solve (solve)" })).toBeVisible();
});

test("each node after another, and each link, is an edge", () => {
	// Arrange
	renderGraph();

	// Act
	const edges = screen
		.getAllByRole("img")
		.map((edge) => edge.getAttribute("aria-label"));

	// Assert
	expect(edges).toEqual(
		expect.arrayContaining([
			"Load (load) to Loop until (raise-loop)",
			"Loop input to Solve (solve)",
			"Solve (solve) to Change (raise)",
			"Loop input to Change (raise)",
		]),
	);
});

test("each node takes focus by keyboard, in the order of the graph", async () => {
	// Arrange
	renderGraph();
	const order = [
		"Load (load)",
		"Loop until (raise-loop)",
		"Loop input",
		"Solve (solve)",
		"Change (raise)",
	];

	// Act
	const focused: (string | null)[] = [];
	for (const _ of order) {
		await userEvent.tab();
		focused.push(document.activeElement?.getAttribute("aria-label") ?? null);
	}

	// Assert
	expect(focused).toEqual(order);
});

test("the graph takes the colour mode of the theme", () => {
	// Arrange
	localStorage.setItem("theme", "dark");

	// Act
	renderGraph();

	// Assert
	expect(screen.getByRole("application", { name: "raise-gas" })).toHaveClass(
		"dark",
	);
});
