import { expect, test, vi } from "vitest";
import { fireEvent, renderWithQuery, screen, userEvent } from "#/test/render";
import { ThemeProvider } from "#/ui/components/theme-provider";
import { FlowGraph } from "./flow-graph";
import type { FlowEditing, FlowItem } from "./flow-layout";

const ITEMS: FlowItem[] = [
	{ kind: "box", id: "load", label: "Load (load)", title: "Load" },
	{ kind: "box", id: "save", label: "Save (save)", title: "Save" },
];

function buildEditing(overrides: Partial<FlowEditing> = {}): FlowEditing {
	return {
		places: {},
		onMove: vi.fn(),
		onSelect: vi.fn(),
		...overrides,
	};
}

function renderGraph(editing?: FlowEditing) {
	return renderWithQuery(
		<ThemeProvider>
			<FlowGraph label="raise-gas" items={ITEMS} editing={editing} />
		</ThemeProvider>,
	);
}

function nodeNamed(name: string) {
	return screen.getByRole("group", { name });
}

test("a graph with no editing cannot be moved or selected", () => {
	// Arrange and act
	renderGraph();

	// Assert
	const node = nodeNamed("Load (load)");
	expect(node).not.toHaveClass("draggable");
	expect(node).not.toHaveClass("selectable");
});

test("a graph that is edited can be moved and selected", () => {
	// Arrange and act
	renderGraph(buildEditing());

	// Assert
	const node = nodeNamed("Load (load)");
	expect(node).toHaveClass("draggable");
	expect(node).toHaveClass("selectable");
});

test("a node reports its selection when it is clicked", () => {
	// Arrange
	const onSelect = vi.fn();
	renderGraph(buildEditing({ onSelect }));

	// Act
	fireEvent.click(nodeNamed("Save (save)"));

	// Assert
	expect(onSelect).toHaveBeenCalledWith("save");
});

test("the selected node is the one the editing names", () => {
	// Arrange and act
	renderGraph(buildEditing({ selectedId: "save" }));

	// Assert
	expect(nodeNamed("Save (save)")).toHaveClass("selected");
	expect(nodeNamed("Load (load)")).not.toHaveClass("selected");
});

test("a selected node reports its new place when an arrow key moves it", async () => {
	// Arrange
	const onMove = vi.fn();
	renderGraph(buildEditing({ selectedId: "load", onMove }));
	nodeNamed("Load (load)").focus();

	// Act
	await userEvent.keyboard("{ArrowRight}");

	// Assert
	expect(onMove).toHaveBeenCalledWith("load", { x: MOVE_STEP, y: 0 });
});

test("a node sits at the place the editing keeps for it", () => {
	// Arrange and act
	renderGraph(buildEditing({ places: { load: { x: 40, y: 120 } } }));

	// Assert
	expect(nodeNamed("Load (load)")).toHaveStyle({
		transform: "translate(40px, 120px)",
	});
});

const MOVE_STEP = 8;
