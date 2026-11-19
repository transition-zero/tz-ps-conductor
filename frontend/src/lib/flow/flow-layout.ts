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
	// The field is one the node cannot run without, so it is drawn as refused.
	isRefused?: boolean;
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
	// A part of the node that holds it, such as a loop's stop test, which the modeller
	// cannot drag and which is drawn apart from the steps.
	isFixed?: boolean;
	// The check refuses this node, so it is marked and its named line with it.
	isRefused?: boolean;
	refusedName?: string;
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
	isRefused?: boolean;
	refusedName?: string;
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

// The graph a modeller edits: which node is selected, and a report of each selection and
// of each order a drop makes. The graph places every node itself, so a drag changes the
// order of the steps and never where a node sits.
export interface FlowEditing {
	selectedId?: string;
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
export type FlowMarkNode = Node<Record<string, never>, "mark">;
export type FlowNode =
	| FlowBoxNode
	| FlowNoteNode
	| FlowGroupNode
	| FlowMarkNode;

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
			selected: node.id === editing.selectedId,
			domAttributes: withEditingHelp(node),
		}),
	);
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

/** Where the modeller dropped the node: the column it now belongs to, and that column
 * top to bottom. Dropping a node inside a group's box puts it in that group, and
 * dropping it outside every group puts it in the outermost column. */
export function readDroppedColumn(
	nodes: readonly FlowNode[],
	dropped: FlowNode,
): { parentId: string | undefined; orderedIds: string[] } {
	const boxes = buildBoxes(nodes);
	const point = centreOf(dropped, boxes);
	const parentId = findContainer(nodes, boxes, point, dropped.id);
	const column = nodes
		.filter((node) => node.parentId === parentId && node.id !== dropped.id)
		.map((node) => ({
			id: node.id,
			y: (boxes.get(node.id)?.y ?? 0) + (node.height ?? 0) / 2,
		}));
	column.push({ id: dropped.id, y: point.y });
	column.sort((left, right) => left.y - right.y);
	return { parentId, orderedIds: column.map((node) => node.id) };
}

interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

// A child's position is its parent's own, so a box of the pane needs every parent added.
function buildBoxes(nodes: readonly FlowNode[]): Map<string, Box> {
	const byId = new Map(nodes.map((node) => [node.id, node]));
	const boxes = new Map<string, Box>();
	const read = (node: FlowNode): Box => {
		const held = boxes.get(node.id);
		if (held !== undefined) {
			return held;
		}
		const parent =
			node.parentId === undefined ? undefined : byId.get(node.parentId);
		const origin = parent === undefined ? { x: 0, y: 0 } : read(parent);
		const box = {
			x: origin.x + node.position.x,
			y: origin.y + node.position.y,
			width: node.width ?? 0,
			height: node.height ?? 0,
		};
		boxes.set(node.id, box);
		return box;
	};
	for (const node of nodes) {
		read(node);
	}
	return boxes;
}

function centreOf(
	dropped: FlowNode,
	boxes: ReadonlyMap<string, Box>,
): { x: number; y: number } {
	const held = boxes.get(dropped.id);
	const origin =
		held === undefined
			? dropped.position
			: {
					x: held.x - dropped.position.x,
					y: held.y - dropped.position.y,
				};
	return {
		x: origin.x + dropped.position.x + (dropped.width ?? 0) / 2,
		y: origin.y + dropped.position.y + (dropped.height ?? 0) / 2,
	};
}

/** The innermost group whose box holds the point. A group the dropped node holds is no
 * target, because a loop cannot run inside itself. */
function findContainer(
	nodes: readonly FlowNode[],
	boxes: ReadonlyMap<string, Box>,
	point: { x: number; y: number },
	droppedId: string,
): string | undefined {
	const held = nodes
		.filter((node) => node.type === "frame" && node.id !== droppedId)
		.filter((node) => !isInside(nodes, node.id, droppedId))
		.filter((node) => holds(boxes.get(node.id), point));
	held.sort(
		(left, right) => areaOf(boxes.get(left.id)) - areaOf(boxes.get(right.id)),
	);
	return held[0]?.id;
}

function isInside(
	nodes: readonly FlowNode[],
	id: string,
	ancestorId: string,
): boolean {
	const byId = new Map(nodes.map((node) => [node.id, node]));
	let held = byId.get(id)?.parentId;
	while (held !== undefined) {
		if (held === ancestorId) {
			return true;
		}
		held = byId.get(held)?.parentId;
	}
	return false;
}

function holds(box: Box | undefined, point: { x: number; y: number }): boolean {
	if (box === undefined) {
		return false;
	}
	return (
		point.x >= box.x &&
		point.x <= box.x + box.width &&
		point.y >= box.y &&
		point.y <= box.y + box.height
	);
}

function areaOf(box: Box | undefined): number {
	return box === undefined ? Number.POSITIVE_INFINITY : box.width * box.height;
}

/** The line that shows where a dropped node would land: the gap it would take in the
 * column the drop names. Nothing while the node would not move. */
export function buildDropMark(
	nodes: readonly FlowNode[],
	dropped: FlowNode,
): { x: number; y: number; width: number } | undefined {
	const { parentId, orderedIds } = readDroppedColumn(nodes, dropped);
	const boxes = buildBoxes(nodes);
	const others = orderedIds.filter((id) => id !== dropped.id);
	const at = orderedIds.indexOf(dropped.id);
	const column = nodes.filter(
		(node) => node.parentId === parentId && node.id !== dropped.id,
	);
	const first = boxes.get(others[0] ?? "");
	if (first === undefined) {
		return undefined;
	}
	const width = Math.max(...column.map((node) => node.width ?? 0), 0);
	const above = at === 0 ? undefined : boxes.get(others[at - 1] ?? "");
	const y =
		above === undefined
			? first.y - ITEM_GAP / 2
			: above.y + above.height + ITEM_GAP / 2;
	return { x: first.x, y, width };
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
		...(kind === "box" &&
			(item as FlowBox).isFixed === true && {
				draggable: false,
			}),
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
