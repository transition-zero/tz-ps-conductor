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

test("a title that opens a panel is a button that cuts a long title", async () => {
	// Arrange
	const opened: string[] = [];
	const items: FlowItem[] = [
		{
			kind: "box",
			id: "load",
			label: "Load (load)",
			title: "Load",
			aside: "load",
			onOpen: () => opened.push("load"),
		},
	];
	renderWithQuery(
		<ThemeProvider>
			<FlowGraph label="raise-gas" items={items} />
		</ThemeProvider>,
	);
	const node = screen.getByRole("group", { name: "Load (load)" });
	const title = within(node).getByRole("button", { name: "Load" });

	// Act
	await userEvent.click(title);

	// Assert
	expect(opened).toEqual(["load"]);
	// The button is the block box, so the ellipsis belongs on it.
	expect(title).toHaveClass("truncate");
});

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

test("a box's tooltip shows the full text of its title with its description", async () => {
	// Arrange
	renderGraph();
	const solve = screen.getByRole("group", { name: "Solve (solve)" });

	// Act
	await userEvent.hover(within(solve).getByText("Solve"));

	// Assert
	expect(await screen.findByText("Solves the network.")).toBeVisible();
	const shown = screen
		.getAllByText("Solve")
		.filter((title) => !solve.contains(title));
	expect(shown).toHaveLength(1);
	expect(shown[0]).toBeVisible();
});

test.each([
	["a box's title", "Change (raise)", "Change"],
	["a box's aside", "Load (load)", "load"],
	["a line's name", "Load (load)", "input"],
	["a line's value", "Load (load)", "base"],
	["a note's title", "Loop input", "Loop input"],
	["a group's title", "Loop until (raise-loop)", "Loop until"],
])(
	"the full text of %s shows while the pointer is on it",
	async (_part, node, text) => {
		// Arrange
		renderGraph();
		const cut = within(screen.getByRole("group", { name: node })).getByText(
			text,
		);

		// Act
		await userEvent.hover(cut);

		// Assert
		expect(cut).toHaveAttribute("title", text);
	},
);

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

test("each node, and the control in it, takes focus by keyboard, in the order of the graph", async () => {
	// Arrange
	renderGraph();
	const order = [
		"Load (load)",
		"Expand Load (load)",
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

const LONG_VALUE =
	"ComponentId(component_type='Generator', name='gas', carrier='natural gas')";

function renderCheck() {
	const items: FlowItem[] = [
		{
			kind: "box",
			id: "check",
			label: "Check (check-gas)",
			title: "Check",
			lines: [{ name: "has_component", value: LONG_VALUE }],
		},
		{ kind: "box", id: "save", label: "Save (save)", title: "Save" },
	];
	return renderWithQuery(
		<ThemeProvider>
			<FlowGraph label="raise-gas" items={items} />
		</ThemeProvider>,
	);
}

function nodeHeight(name: string): string | undefined {
	const node = screen.getByRole("group", { name });
	return (node as HTMLElement).style.height;
}

test("expanding a box shows each value in full, wrapped, and makes the box taller", async () => {
	// Arrange
	renderCheck();
	const check = screen.getByRole("group", { name: "Check (check-gas)" });
	const cutHeight = nodeHeight("Check (check-gas)");

	// Act
	await userEvent.click(
		within(check).getByRole("button", { name: "Expand Check (check-gas)" }),
	);

	// Assert
	const value = within(check).getByText(LONG_VALUE);
	expect(value).not.toHaveClass("truncate");
	expect(value).toHaveClass("whitespace-pre-wrap", "break-all");
	expect(value.style.width).toBe("35ch");
	expect(nodeHeight("Check (check-gas)")).not.toBe(cutHeight);
	expect(
		within(check).getByRole("button", { name: "Collapse Check (check-gas)" }),
	).toHaveAttribute("aria-expanded", "true");
});

test("collapsing an expanded box cuts each value to one row again", async () => {
	// Arrange
	renderCheck();
	const check = screen.getByRole("group", { name: "Check (check-gas)" });
	const cutHeight = nodeHeight("Check (check-gas)");
	await userEvent.click(
		within(check).getByRole("button", { name: "Expand Check (check-gas)" }),
	);

	// Act
	await userEvent.click(
		within(check).getByRole("button", { name: "Collapse Check (check-gas)" }),
	);

	// Assert
	expect(within(check).getByText(LONG_VALUE)).toHaveClass("truncate");
	expect(nodeHeight("Check (check-gas)")).toBe(cutHeight);
});

test("a box with no lines has nothing to expand", () => {
	// Arrange
	renderCheck();

	// Act
	const save = screen.getByRole("group", { name: "Save (save)" });

	// Assert
	expect(within(save).queryByRole("button")).not.toBeInTheDocument();
});

test("a box whose only row is its reason expands to show the reason in full", async () => {
	// Arrange
	const reason =
		"the network holds no Generator 'gas', and the check needs one";
	renderWithQuery(
		<ThemeProvider>
			<FlowGraph
				label="raise-gas"
				items={[
					{
						kind: "box",
						id: "check",
						label: "Check (check-gas)",
						title: "Check",
						reason,
					},
				]}
			/>
		</ThemeProvider>,
	);
	const check = screen.getByRole("group", { name: "Check (check-gas)" });

	// Act
	await userEvent.click(
		within(check).getByRole("button", { name: "Expand Check (check-gas)" }),
	);

	// Assert
	expect(within(check).getByText(reason)).toHaveClass("break-all");
});
