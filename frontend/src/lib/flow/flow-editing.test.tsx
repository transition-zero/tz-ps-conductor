import { ReactFlowProvider, useStore } from "@xyflow/react";
import { expect, test, vi } from "vitest";
import { fireEvent, renderWithQuery, screen } from "#/test/render";
import { ThemeProvider } from "#/ui/components/theme-provider";
import { FlowGraph } from "./flow-graph";
import type { FlowEditing, FlowItem } from "./flow-layout";

const ITEMS: FlowItem[] = [
	{ kind: "box", id: "load", label: "Load (load)", title: "Load" },
	{ kind: "box", id: "save", label: "Save (save)", title: "Save" },
];

function buildEditing(overrides: Partial<FlowEditing> = {}): FlowEditing {
	return {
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

test("switching the selection to another node reports that node, not nothing", () => {
	// Arrange
	const onSelect = vi.fn();
	renderGraph(buildEditing({ selectedId: "save", onSelect }));

	// Act
	// React Flow reports the deselection of `save` and the selection of `load` in one
	// batch, and the order of the two is its own.
	fireEvent.click(nodeNamed("Load (load)"));

	// Assert
	expect(onSelect).toHaveBeenLastCalledWith("load");
});

test("a node whose id names a property of Object keeps its automatic place", () => {
	// Arrange and act
	renderWithQuery(
		<ThemeProvider>
			<FlowGraph
				label="raise-gas"
				items={[
					{
						kind: "box",
						id: "constructor",
						label: "Load (load)",
						title: "Load",
					},
				]}
				editing={buildEditing()}
			/>
		</ThemeProvider>,
	);

	// Assert
	expect(nodeNamed("Load (load)")).toHaveStyle({ transform: "translate(0px)" });
});

test("an edited node says how to select and move it, and keeps its description", () => {
	// Arrange
	renderWithQuery(
		<ThemeProvider>
			<FlowGraph
				label="raise-gas"
				items={[
					{
						kind: "box",
						id: "solve",
						label: "Solve (solve)",
						title: "Solve",
						description: "Solves the network.",
					},
				]}
				editing={buildEditing()}
			/>
		</ThemeProvider>,
	);

	// Act
	const node = nodeNamed("Solve (solve)");

	// Assert
	expect(node).toHaveAccessibleDescription(/Solves the network\./);
	expect(node).toHaveAccessibleDescription(/arrow keys/);
});

// The store is the only place the limit of a pan can be read: jsdom lays nothing out, so
// no drag of the pane moves the graph.
function PanLimit() {
	const extent = useStore((state) => state.translateExtent);
	return <output>{JSON.stringify(extent)}</output>;
}

function renderWithPanLimit(editing: FlowEditing) {
	return renderWithQuery(
		<ReactFlowProvider>
			<ThemeProvider>
				<FlowGraph label="raise-gas" items={ITEMS} editing={editing} />
			</ThemeProvider>
			<PanLimit />
		</ReactFlowProvider>,
	);
}

test("the graph pans no further than the nodes and one viewport past them", () => {
	// Arrange and act
	renderWithPanLimit(buildEditing());

	// Assert
	// jsdom measures the graph's box as zero, so the viewport adds nothing here.
	expect(screen.getByRole("status")).toHaveTextContent("[[0,0],[288,112]]");
});
