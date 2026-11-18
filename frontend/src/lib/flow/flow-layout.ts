import {
	type CoordinateExtent,
	type Edge,
	MarkerType,
	type Node,
	type NodeHandle,
	Position,
} from "@xyflow/react";
import type { Tone } from "#/ui/components/status";

export interface FlowLine {
	name: string;
	value: string;
}

// A pill at the end of a header.
export interface FlowStatus {
	tone: Tone;
	text: string;
	isPulsing: boolean;
}

export interface FlowDot {
	id: string;
	// The accessible name of the dot, and its tooltip.
	label: string;
	tone: Tone;
	isPulsing: boolean;
	isSelected: boolean;
}

// A row of dots below a group's lines, of which one is selected.
export interface FlowStrip {
	label: string;
	dots: readonly FlowDot[];
	onSelect: (id: string) => void;
}

// Whether a box or a group shows each value in full, wrapped, or cut to one row.
export interface FlowExpansion {
	isExpanded: boolean;
	onToggle: () => void;
}

export interface FlowBox {
	kind: "box";
	id: string;
	// The accessible name of the node.
	label: string;
	title: string;
	// Shown while the pointer is on the title, and the node's accessible description.
	description?: string;
	aside?: string;
	status?: FlowStatus;
	lines?: readonly FlowLine[];
	reason?: string;
	expansion?: FlowExpansion;
	// Set to make the node's title a button, which opens whatever the caller shows beside
	// the graph.
	onOpen?: () => void;
	isOpen?: boolean;
}

export interface FlowNote {
	kind: "note";
	id: string;
	label: string;
	title: string;
}

// A frame that holds its columns side by side, each column top to bottom.
export interface FlowGroup {
	kind: "group";
	id: string;
	label: string;
	title: string;
	aside?: string;
	status?: FlowStatus;
	lines?: readonly FlowLine[];
	reason?: string;
	strip?: FlowStrip;
	expansion?: FlowExpansion;
	columns: readonly (readonly FlowItem[])[];
}

export type FlowItem = FlowBox | FlowNote | FlowGroup;

export interface FlowPlace {
	x: number;
	y: number;
}

// The graph a modeller edits: where each moved node sits, which node is selected, and a
// report of each move and each selection.
export interface FlowEditing {
	places: Readonly<Record<string, FlowPlace>>;
	selectedId?: string;
	onMove: (id: string, place: FlowPlace) => void;
	onSelect: (id: string | undefined) => void;
	// The nodes of one column, top to bottom, after a move changed their order. The column
	// is the graph's own, so `parentId` names the group that holds it, or nothing for the
	// outermost column.
	onOrder?: (parentId: string | undefined, orderedIds: string[]) => void;
}

// An edge beside the column, for a node that reads one other than the node above it.
export interface FlowLink {
	from: string;
	to: string;
}

// How many characters of a value an expanded node draws on one row.
type Wrap = { charsPerLine: number };

export type FlowBoxNode = Node<Omit<FlowBox, "kind" | "id"> & Wrap, "box">;
export type FlowNoteNode = Node<Omit<FlowNote, "kind" | "id">, "note">;
export type FlowGroupNode = Node<
	Omit<FlowGroup, "kind" | "id" | "columns"> & Wrap,
	"frame"
>;
export type FlowNode = FlowBoxNode | FlowNoteNode | FlowGroupNode;

export interface FlowLayout {
	nodes: FlowNode[];
	edges: Edge[];
}

// The pixel sizes the nodes in `flow-nodes.tsx` draw at.
const BOX_WIDTH = 288;
const HEADER_HEIGHT = 40;
const LINE_HEIGHT = 20;
const LINES_PADDING = 8;
const STRIP_HEIGHT = 32;
const LINES_INSET = 12;
// At least the width of one character of the font of a value; a row holds whole `ch`, so a
// wider guess wraps sooner but never overflows.
const CHAR_WIDTH = 7.5;
const NOTE_WIDTH = 144;
const NOTE_HEIGHT = 32;
const GROUP_PADDING = 16;
const ITEM_GAP = 32;
const COLUMN_GAP = 24;

export const HANDLE = {
	in: "in",
	out: "out",
	linkIn: "link-in",
	linkOut: "link-out",
} as const;

const ARROW = { type: MarkerType.ArrowClosed, width: 16, height: 16 };

const DASHED = { strokeDasharray: "4 4" };

// xyflow's own stylesheet sets `outline: none` on `.react-flow__node.selectable:focus-visible`,
// which beats a Tailwind utility, so the width and the colour are marked important.
const FOCUS_RING =
	"rounded-md focus-visible:outline-2! focus-visible:outline-offset-2 focus-visible:outline-ring!";

export interface FlowSize {
	width: number;
	height: number;
}

interface Point {
	x: number;
	y: number;
}

// What a node a modeller can move says beyond its own description.
export const EDITING_HELP =
	"Press enter to select this node. Use the arrow keys to move the selected node.";

export function withEditing(
	nodes: readonly FlowNode[],
	editing: FlowEditing,
): FlowNode[] {
	return nodes.map(
		(node): FlowNode => ({
			...node,
			position: readPlace(editing.places, node.id) ?? node.position,
			selected: node.id === editing.selectedId,
			domAttributes: withEditingHelp(node),
		}),
	);
}

// Own property only: a node id such as `constructor` would otherwise read a property of
// Object, and the node would take a function as its place.
function readPlace(
	places: Readonly<Record<string, FlowPlace>>,
	id: string,
): FlowPlace | undefined {
	return Object.hasOwn(places, id) ? places[id] : undefined;
}

/** The node carries one accessible description, because `aria-describedby` wins over
 * `aria-description` in a browser and `buildNode` suppresses the first. */
function withEditingHelp(node: FlowNode): Record<string, string | undefined> {
	const held = node.domAttributes?.["aria-description"];
	return {
		"aria-describedby": undefined,
		"aria-description":
			held === undefined ? EDITING_HELP : `${held} ${EDITING_HELP}`,
	};
}

/** How far a modeller may pan: the nodes, and one viewport past them on each side, so
 * part of a node is always on screen. */
export function buildPanExtent(
	nodes: readonly FlowNode[],
	viewport: FlowSize,
): CoordinateExtent {
	const [[left, top], [right, bottom]] = boundNodes(nodes);
	return [
		[left - viewport.width, top - viewport.height],
		[right + viewport.width, bottom + viewport.height],
	];
}

// A node inside a group is placed against the group, which the bounds already hold.
function boundNodes(nodes: readonly FlowNode[]): CoordinateExtent {
	const placed = nodes.filter((node) => node.parentId === undefined);
	if (placed.length === 0) {
		return [
			[0, 0],
			[0, 0],
		];
	}
	const rights = placed.map((node) => node.position.x + (node.width ?? 0));
	const bottoms = placed.map((node) => node.position.y + (node.height ?? 0));
	return [
		[
			Math.min(...placed.map((node) => node.position.x)),
			Math.min(...placed.map((node) => node.position.y)),
		],
		[Math.max(...rights), Math.max(...bottoms)],
	];
}

export function layoutFlow(
	items: readonly FlowItem[],
	links: readonly FlowLink[] = [],
): FlowLayout {
	const layout: FlowLayout = { nodes: [], edges: [] };
	placeColumn(items, { x: 0, y: 0 }, undefined, layout);
	const labels = new Map(
		layout.nodes.map((node) => [node.id, node.data.label]),
	);
	layout.edges.push(...links.flatMap((link) => linkEdges(link, labels)));
	return layout;
}

function placeColumn(
	items: readonly FlowItem[],
	origin: Point,
	parentId: string | undefined,
	layout: FlowLayout,
) {
	const { width } = measureColumn(items);
	let y = origin.y;
	items.forEach((item, index) => {
		const size = measure(item);
		const position = { x: origin.x + (width - size.width) / 2, y };
		layout.nodes.push(buildNode(item, size, position, parentId));
		const before = items[index - 1];
		if (before !== undefined) {
			layout.edges.push(sequenceEdge(before, item));
		}
		if (item.kind === "group") {
			placeGroupColumns(item, layout);
		}
		y += size.height + ITEM_GAP;
	});
}

function placeGroupColumns(group: FlowGroup, layout: FlowLayout) {
	let x = GROUP_PADDING;
	for (const column of group.columns) {
		const y = headerHeight(group, measureGroup(group).width);
		placeColumn(column, { x, y }, group.id, layout);
		x += measureColumn(column).width + COLUMN_GAP;
	}
}

function measure(item: FlowItem): FlowSize {
	switch (item.kind) {
		case "note":
			return { width: NOTE_WIDTH, height: NOTE_HEIGHT };
		case "box":
			return { width: BOX_WIDTH, height: headerHeight(item, BOX_WIDTH) };
		case "group":
			return measureGroup(item);
	}
}

function measureGroup(group: FlowGroup): FlowSize {
	const columns = group.columns.map(measureColumn);
	const widths = columns.map((column) => column.width);
	const width =
		2 * GROUP_PADDING +
		sum(widths) +
		COLUMN_GAP * Math.max(0, columns.length - 1);
	return {
		width,
		height:
			headerHeight(group, width) +
			Math.max(0, ...columns.map((column) => column.height)) +
			GROUP_PADDING,
	};
}

function measureColumn(items: readonly FlowItem[]): FlowSize {
	const sizes = items.map(measure);
	return {
		width: Math.max(BOX_WIDTH, ...sizes.map((size) => size.width)),
		height:
			sum(sizes.map((size) => size.height)) +
			ITEM_GAP * Math.max(0, items.length - 1),
	};
}

function headerHeight(item: FlowBox | FlowGroup, width: number): number {
	const hasStrip = item.kind === "group" && item.strip !== undefined;
	return (
		HEADER_HEIGHT + linesHeight(item, width) + (hasStrip ? STRIP_HEIGHT : 0)
	);
}

function linesHeight(item: FlowBox | FlowGroup, width: number): number {
	const lines = listShownLines(item);
	if (lines.length === 0) {
		return 0;
	}
	const perLine = charsPerLine(width);
	const rows = item.expansion?.isExpanded
		? sum(lines.map(({ value }) => 1 + countWrappedRows(value, perLine)))
		: lines.length;
	return rows * LINE_HEIGHT + LINES_PADDING;
}

// The rows a node draws below its header: its lines, then its reason.
export function listShownLines({
	lines = [],
	reason,
}: Pick<FlowBox, "lines" | "reason">): FlowLine[] {
	return reason === undefined
		? [...lines]
		: [...lines, { name: "reason", value: reason }];
}

function charsPerLine(width: number): number {
	return Math.floor((width - 2 * LINES_INSET) / CHAR_WIDTH);
}

function countWrappedRows(text: string, perLine: number): number {
	const paragraphs = text.split("\n");
	return sum(
		paragraphs.map((part) => Math.max(1, Math.ceil(part.length / perLine))),
	);
}

function sum(values: readonly number[]): number {
	return values.reduce((total, value) => total + value, 0);
}

function buildNode(
	item: FlowItem,
	size: FlowSize,
	position: Point,
	parentId: string | undefined,
): FlowNode {
	const { kind, id, ...data } = item;
	const wrap = { charsPerLine: charsPerLine(size.width) };
	const common = {
		id,
		position,
		...size,
		ariaLabel: item.label,
		className: FOCUS_RING,
		handles: buildHandles(size),
		...(parentId !== undefined && { parentId }),
	};
	if (kind === "group") {
		const { columns: _columns, ...groupData } = data as Omit<
			FlowGroup,
			"kind" | "id"
		>;
		return { ...common, type: "frame", data: { ...groupData, ...wrap } };
	}
	if (kind === "note") {
		return { ...common, type: "note", data: data as FlowNoteNode["data"] };
	}
	const { description } = data as FlowBoxNode["data"];
	return {
		...common,
		type: "box",
		data: { ...(data as Omit<FlowBox, "kind" | "id">), ...wrap },
		...(description !== undefined && {
			// React Flow's own `aria-describedby` names its empty keyboard help, and a browser takes it over `aria-description`.
			domAttributes: {
				"aria-describedby": undefined,
				"aria-description": description,
			},
		}),
	};
}

function buildHandles({ width, height }: FlowSize): NodeHandle[] {
	return [
		{
			id: HANDLE.in,
			type: "target",
			position: Position.Top,
			x: width / 2,
			y: 0,
		},
		{
			id: HANDLE.out,
			type: "source",
			position: Position.Bottom,
			x: width / 2,
			y: height,
		},
		{
			id: HANDLE.linkIn,
			type: "target",
			position: Position.Right,
			x: width,
			y: height / 2,
		},
		{
			id: HANDLE.linkOut,
			type: "source",
			position: Position.Right,
			x: width,
			y: height / 2,
		},
	];
}

function sequenceEdge(from: FlowItem, to: FlowItem): Edge {
	return {
		id: `${from.id}->${to.id}`,
		source: from.id,
		target: to.id,
		sourceHandle: HANDLE.out,
		targetHandle: HANDLE.in,
		type: "straight",
		markerEnd: ARROW,
		ariaLabel: `${from.label} to ${to.label}`,
	};
}

function linkEdges(link: FlowLink, labels: Map<string, string>): Edge[] {
	const from = labels.get(link.from);
	const to = labels.get(link.to);
	if (from === undefined || to === undefined) {
		return [];
	}
	return [
		{
			id: `${link.from}~>${link.to}`,
			source: link.from,
			target: link.to,
			sourceHandle: HANDLE.linkOut,
			targetHandle: HANDLE.linkIn,
			type: "smoothstep",
			markerEnd: ARROW,
			style: DASHED,
			ariaLabel: `${from} to ${to}`,
		},
	];
}
