import { expect, test } from "vitest";
import { type FlowItem, layoutFlow } from "./flow-layout";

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
