import { expect, test } from "vitest";
import {
	buildDropMark,
	buildPanExtent,
	type FlowBox,
	type FlowGroup,
	type FlowItem,
	type FlowNode,
	layoutFlow,
	readDroppedColumn,
} from "./flow-layout";

function box(id: string, lines = 0): FlowItem {
	return {
		kind: "box",
		id,
		label: id,
		title: id,
		lines: Array.from({ length: lines }, (_, index) => ({
			name: `line-${index}`,
			value: "1",
		})),
	};
}

function placed(items: FlowItem[]) {
	return layoutFlow(items).nodes.map(
		({ id, parentId, position, width, height }) => ({
			id,
			parentId,
			...position,
			width,
			height,
		}),
	);
}

test("each node sits below the one before it, in one column", () => {
	// Arrange
	const items = [
		box("load"),
		box("check", 2),
		{ kind: "note", id: "end", label: "End", title: "End" } as const,
	];

	// Act
	const nodes = placed(items);

	// Assert
	expect(nodes).toEqual([
		{ id: "load", parentId: undefined, x: 0, y: 0, width: 288, height: 40 },
		{ id: "check", parentId: undefined, x: 0, y: 72, width: 288, height: 88 },
		{ id: "end", parentId: undefined, x: 72, y: 192, width: 144, height: 32 },
	]);
});

test("a group holds its body below its header, and the column centres the narrower nodes", () => {
	// Arrange
	const items: FlowItem[] = [
		box("load"),
		{
			kind: "group",
			id: "loop",
			label: "loop",
			title: "Loop until",
			lines: [{ name: "max_passes", value: "max_passes" }],
			columns: [[box("solve"), box("raise")]],
		},
	];

	// Act
	const nodes = placed(items);

	// Assert
	expect(nodes).toEqual([
		{ id: "load", parentId: undefined, x: 16, y: 0, width: 288, height: 40 },
		{ id: "loop", parentId: undefined, x: 0, y: 72, width: 320, height: 196 },
		{ id: "solve", parentId: "loop", x: 16, y: 68, width: 288, height: 40 },
		{ id: "raise", parentId: "loop", x: 16, y: 140, width: 288, height: 40 },
	]);
});

test("a group with a strip of dots holds its body below the strip", () => {
	// Arrange
	const items: FlowItem[] = [
		{
			kind: "group",
			id: "loop",
			label: "loop",
			title: "Loop until",
			lines: [{ name: "max_passes", value: "max_passes" }],
			strip: {
				label: "Passes",
				dots: [
					{
						id: "1",
						label: "Pass 1",
						tone: "success",
						isPulsing: false,
						isSelected: true,
					},
				],
				onSelect: () => undefined,
			},
			columns: [[box("solve")]],
		},
	];

	// Act
	const nodes = placed(items);

	// Assert
	expect(nodes).toEqual([
		{ id: "loop", parentId: undefined, x: 0, y: 0, width: 320, height: 156 },
		{ id: "solve", parentId: "loop", x: 16, y: 100, width: 288, height: 40 },
	]);
});

test("a group with two columns holds them side by side", () => {
	// Arrange
	const items: FlowItem[] = [
		{
			kind: "group",
			id: "if",
			label: "if",
			title: "If",
			columns: [[box("cheap")], [box("dear"), box("dearer")]],
		},
	];

	// Act
	const nodes = placed(items);

	// Assert
	expect(nodes).toEqual([
		{ id: "if", parentId: undefined, x: 0, y: 0, width: 632, height: 168 },
		{ id: "cheap", parentId: "if", x: 16, y: 40, width: 288, height: 40 },
		{ id: "dear", parentId: "if", x: 328, y: 40, width: 288, height: 40 },
		{ id: "dearer", parentId: "if", x: 328, y: 112, width: 288, height: 40 },
	]);
});

test("each node after another in its column has an edge from it", () => {
	// Arrange
	const items: FlowItem[] = [
		box("load"),
		{
			kind: "group",
			id: "loop",
			label: "loop",
			title: "Loop until",
			columns: [[box("solve"), box("raise")]],
		},
		box("save"),
	];

	// Act
	const { edges } = layoutFlow(items);

	// Assert
	expect(
		edges.map(({ source, target, sourceHandle, targetHandle }) => [
			source,
			target,
			sourceHandle,
			targetHandle,
		]),
	).toEqual([
		["load", "loop", "out", "in"],
		["solve", "raise", "out", "in"],
		["loop", "save", "out", "in"],
	]);
});

test("a link is an edge beside the column, and a link to a node not drawn is none", () => {
	// Arrange
	const items = [box("start"), box("solve"), box("raise")];
	const links = [
		{ from: "start", to: "raise" },
		{ from: "gone", to: "raise" },
	];

	// Act
	const { edges } = layoutFlow(items, links);

	// Assert
	expect(
		edges
			.filter(({ sourceHandle }) => sourceHandle === "link-out")
			.map(({ source, target, targetHandle, ariaLabel }) => [
				source,
				target,
				targetHandle,
				ariaLabel,
			]),
	).toEqual([["start", "raise", "link-in", "start to raise"]]);
});

test("a reason counts as one more line of its node", () => {
	// Arrange
	const items: FlowItem[] = [
		{
			kind: "box",
			id: "check",
			label: "check",
			title: "check",
			lines: [{ name: "network", value: "load" }],
			reason: "the network has no Generator 'gas'",
		},
		{
			kind: "box",
			id: "solve",
			label: "solve",
			title: "solve",
			reason: "infeasible",
		},
	];

	// Act
	const nodes = placed(items);

	// Assert
	expect(nodes).toEqual([
		{ id: "check", parentId: undefined, x: 0, y: 0, width: 288, height: 88 },
		{ id: "solve", parentId: undefined, x: 0, y: 120, width: 288, height: 68 },
	]);
});

// A box holds 35 characters on a row: (288 - 2 * 12) / 7.5, rounded down.
const SEVENTY_CHARACTERS = "x".repeat(70);

function expandable(item: FlowBox | FlowGroup, isExpanded: boolean): FlowItem {
	return { ...item, expansion: { isExpanded, onToggle: () => {} } };
}

function lineBox(id: string, value: string): FlowBox {
	return {
		kind: "box",
		id,
		label: id,
		title: id,
		lines: [{ name: "has_component", value }],
	};
}

test("an expanded box gives each value a row for its name and a row for each 35 characters", () => {
	// Arrange
	const items = [
		expandable(lineBox("cut", SEVENTY_CHARACTERS), false),
		expandable(lineBox("whole", SEVENTY_CHARACTERS), true),
		expandable(lineBox("one-more", `${SEVENTY_CHARACTERS}x`), true),
		expandable(lineBox("two-paragraphs", "a\nb"), true),
	];

	// Act
	const heights = placed(items).map(({ id, height }) => [id, height]);

	// Assert
	expect(heights).toEqual([
		["cut", 40 + 20 + 8],
		["whole", 40 + 3 * 20 + 8],
		["one-more", 40 + 4 * 20 + 8],
		["two-paragraphs", 40 + 3 * 20 + 8],
	]);
});

test("an expanded group moves its body down by the rows its values take", () => {
	// Arrange
	const group: FlowGroup = {
		kind: "group",
		id: "loop",
		label: "loop",
		title: "Loop until",
		lines: [{ name: "max_passes", value: SEVENTY_CHARACTERS }],
		columns: [[box("solve")]],
	};

	// Act
	const [cut, whole] = [false, true].map((isExpanded) =>
		placed([expandable(group, isExpanded)]).find(({ id }) => id === "solve"),
	);

	// Assert
	expect(cut?.y).toBe(40 + 20 + 8);
	expect(whole?.y).toBe(40 + 3 * 20 + 8);
});

test("each node tells how many characters of a value an expanded row holds", () => {
	// Arrange
	const items = [lineBox("check", "1")];

	// Act
	const [node] = layoutFlow(items).nodes;

	// Assert
	expect(node?.data).toHaveProperty("charsPerLine", 35);
});

test("an expanded box wraps its reason as it wraps its values", () => {
	// Arrange
	const solve: FlowBox = {
		kind: "box",
		id: "solve",
		label: "solve",
		title: "solve",
		reason: SEVENTY_CHARACTERS,
	};

	// Act
	const [node] = placed([expandable(solve, true)]);

	// Assert
	expect(node?.height).toBe(40 + 3 * 20 + 8);
});

test("a modeller may pan one viewport past the nodes", () => {
	// Arrange
	const { nodes } = layoutFlow([box("load"), box("solve")]);

	// Act
	const extent = buildPanExtent(nodes, { width: 500, height: 400 });

	// Assert
	expect(extent).toEqual([
		[-500, -400],
		[788, 512],
	]);
});

test("a node far from the others moves the limit of the pan", () => {
	// Arrange
	const { nodes } = layoutFlow([box("load")]);
	const moved = nodes.map((node) =>
		node.id === "load" ? { ...node, position: { x: 1000, y: 600 } } : node,
	);

	// Act
	const extent = buildPanExtent(moved, { width: 500, height: 400 });

	// Assert
	expect(extent).toEqual([
		[500, 200],
		[1788, 1040],
	]);
});

test("a node inside a group counts for nothing: the group already holds it", () => {
	// Arrange
	const loop: FlowGroup = {
		kind: "group",
		id: "loop",
		label: "loop",
		title: "loop",
		columns: [[box("solve")]],
	};
	const { nodes } = layoutFlow([loop]);
	const moved = nodes.map((node) =>
		node.id === "loop" ? { ...node, position: { x: 1000, y: 0 } } : node,
	);

	// Act
	const [[left]] = buildPanExtent(moved, { width: 0, height: 0 });

	// Assert
	expect(left).toBe(1000);
});

test("a graph with no node may pan one viewport from the origin", () => {
	// Arrange and act
	const extent = buildPanExtent([], { width: 500, height: 400 });

	// Assert
	expect(extent).toEqual([
		[-500, -400],
		[500, 400],
	]);
});

test("a node dropped below another takes its place in the column", () => {
	// Arrange
	const { nodes } = layoutFlow([box("load"), box("save")]);
	const [load, save] = nodes as [FlowNode, FlowNode];
	const dropped: FlowNode = {
		...load,
		position: { x: load.position.x, y: save.position.y + 40 },
	};

	// Act
	const { parentId, orderedIds } = readDroppedColumn([dropped, save], dropped);

	// Assert
	expect(parentId).toBeUndefined();
	expect(orderedIds).toEqual(["save", "load"]);
});

test("a node dropped inside a group's box joins that group", () => {
	// Arrange
	const loop: FlowGroup = {
		kind: "group",
		id: "loop",
		label: "loop",
		title: "loop",
		columns: [[box("solve")]],
	};
	const { nodes } = layoutFlow([loop, box("save")]);
	const group = nodes.find((node) => node.id === "loop") as FlowNode;
	const save = nodes.find((node) => node.id === "save") as FlowNode;
	const dropped: FlowNode = {
		...save,
		position: { x: group.position.x + 8, y: group.position.y + 8 },
	};

	// Act
	const { parentId } = readDroppedColumn(
		nodes.map((node) => (node.id === "save" ? dropped : node)),
		dropped,
	);

	// Assert
	expect(parentId).toBe("loop");
});

test("the drop mark sits in the gap the dropped node would take", () => {
	// Arrange
	const { nodes } = layoutFlow([box("load"), box("save")]);
	const [load, save] = nodes as [FlowNode, FlowNode];
	const dropped: FlowNode = {
		...load,
		position: { x: load.position.x, y: save.position.y + 40 },
	};

	// Act
	const mark = buildDropMark([dropped, save], dropped);

	// Assert
	// The node would land after save, so the mark sits below save's box.
	expect(mark?.y).toBeGreaterThan(save.position.y);
	expect(mark?.width).toBe(save.width);
});

test("a fixed box cannot be dragged", () => {
	// Arrange and act
	const stop: FlowBox = { ...(box("stop") as FlowBox), isFixed: true };
	const { nodes } = layoutFlow([stop]);

	// Assert
	expect(nodes[0]?.draggable).toBe(false);
});
