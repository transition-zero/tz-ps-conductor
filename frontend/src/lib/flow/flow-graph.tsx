import {
	type AriaLabelConfig,
	Controls,
	type NodeChange,
	ReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
	type CSSProperties,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTheme } from "#/ui/components/theme-provider";
import { toggleId, withExpansion } from "./flow-expansion";
import {
	buildPanExtent,
	type FlowEditing,
	type FlowItem,
	type FlowLink,
	type FlowNode,
	type FlowSize,
	layoutFlow,
	withEditing,
} from "./flow-layout";
import { NODE_TYPES } from "./flow-nodes";

// No literal colours: the tokens already switch on the root's `dark` class.
const THEME = {
	"--xy-background-color": "var(--background)",
	"--xy-edge-stroke": "var(--muted-foreground)",
	"--xy-edge-stroke-width": "1.5",
	"--xy-handle-background-color": "transparent",
	"--xy-handle-border-color": "transparent",
	"--xy-controls-button-background-color": "var(--background)",
	"--xy-controls-button-background-color-hover": "var(--muted)",
	"--xy-controls-button-color": "var(--foreground)",
	"--xy-controls-button-color-hover": "var(--foreground)",
	"--xy-controls-button-border-color": "var(--border)",
	"--xy-controls-box-shadow": "0 0 0 1px var(--border)",
	"--xy-attribution-background-color": "transparent",
} as CSSProperties;

// Nothing in the graph can be selected, moved or removed, so the default instructions say nothing true.
const READ_ONLY_LABELS: Partial<AriaLabelConfig> = {
	"node.a11yDescription.default": "",
	"node.a11yDescription.keyboardDisabled": "",
	"edge.a11yDescription.default": "",
};

const FIT_VIEW = { padding: 0.1, maxZoom: 1 };

// The grid a move snaps to, which is also how far one arrow key moves a node.
const MOVE_STEP = 8;
const MOVE_GRID: [number, number] = [MOVE_STEP, MOVE_STEP];

// The graph fills its parent, so the parent must have a height of its own.
export function FlowGraph({
	label,
	items,
	links,
	editing,
}: {
	label: string;
	items: readonly FlowItem[];
	links?: readonly FlowLink[];
	// Without it the graph is read-only: nothing can be selected, moved or removed.
	editing?: FlowEditing;
}) {
	const { resolvedTheme } = useTheme();
	const pane = useRef<HTMLDivElement>(null);
	const viewport = usePaneSize(pane);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const { nodes, edges } = useMemo(() => {
		const onToggle = (id: string) =>
			setExpandedIds((current) => toggleId(current, id));
		const expanded = withExpansion(items, { ids: expandedIds, onToggle });
		const laid = layoutFlow(expanded, links);
		if (editing === undefined) {
			return laid;
		}
		return { ...laid, nodes: withEditing(laid.nodes, editing) };
	}, [items, links, expandedIds, editing]);
	const isEditable = editing !== undefined;
	const panExtent = useMemo(
		() => buildPanExtent(nodes, viewport),
		[nodes, viewport],
	);
	return (
		<ReactFlow
			ref={pane}
			aria-label={label}
			nodes={nodes}
			edges={edges}
			nodeTypes={NODE_TYPES}
			colorMode={resolvedTheme}
			style={THEME}
			fitView
			fitViewOptions={FIT_VIEW}
			minZoom={0.25}
			translateExtent={panExtent}
			nodesDraggable={isEditable}
			nodesConnectable={false}
			elementsSelectable={isEditable}
			edgesFocusable={false}
			zoomOnScroll={false}
			zoomOnDoubleClick={false}
			preventScrolling={false}
			snapToGrid={isEditable}
			snapGrid={MOVE_GRID}
			onNodesChange={
				editing === undefined
					? undefined
					: (changes) => reportChanges(changes, editing)
			}
			onNodeDragStop={
				editing === undefined
					? undefined
					: (_event, dropped) => reportOrder(nodes, dropped, editing)
			}
			onPaneClick={
				editing === undefined ? undefined : () => editing.onSelect(undefined)
			}
			ariaLabelConfig={isEditable ? undefined : READ_ONLY_LABELS}
		>
			<Controls showInteractive={false} />
		</ReactFlow>
	);
}

/** The graph's own box, which is how far past the nodes a modeller may pan. A box that
 * was never measured is zero, and the limit is then the nodes themselves. */
function usePaneSize(pane: RefObject<HTMLDivElement | null>): FlowSize {
	const [size, setSize] = useState<FlowSize>({ width: 0, height: 0 });
	useEffect(() => {
		const element = pane.current;
		if (element === null) {
			return;
		}
		const observer = new ResizeObserver(() =>
			setSize({ width: element.clientWidth, height: element.clientHeight }),
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [pane]);
	return size;
}

function reportChanges(
	changes: NodeChange<FlowNode>[],
	editing: FlowEditing,
): void {
	reportSelection(changes, editing);
}

/** Where the modeller dropped the node: the column it now belongs to, and that column
 * top to bottom. Dropping a node inside a group's box puts it in that group, and
 * dropping it outside every group puts it in the outermost column. */
function reportOrder(
	nodes: readonly FlowNode[],
	dropped: FlowNode,
	editing: FlowEditing,
): void {
	if (editing.onOrder === undefined) {
		return;
	}
	const boxes = buildBoxes(nodes);
	const point = centreOf(dropped, boxes);
	const parentId = findContainer(nodes, boxes, point, dropped.id);
	const column = nodes
		.filter((node) => node.parentId === parentId && node.id !== dropped.id)
		.map((node) => ({ id: node.id, y: boxes.get(node.id)?.y ?? 0 }));
	column.push({ id: dropped.id, y: point.y });
	column.sort((left, right) => left.y - right.y);
	editing.onOrder(
		parentId,
		column.map((node) => node.id),
	);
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

/** One batch holds the node that was picked and the one that was dropped, in an order of
 * React Flow's own, so a selection wins over a deselection in the same batch. */
function reportSelection(
	changes: NodeChange<FlowNode>[],
	editing: FlowEditing,
): void {
	const selections = changes.filter((change) => change.type === "select");
	if (selections.length === 0) {
		return;
	}
	const picked = selections.find((change) => change.selected);
	editing.onSelect(picked?.id);
}
