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
	for (const change of changes) {
		if (change.type === "position" && change.position !== undefined) {
			editing.onMove(change.id, change.position);
		}
	}
	reportSelection(changes, editing);
}

/** The column the dropped node sits in, top to bottom. A modeller drags a node above
 * another to put it first, so the order on screen is the order the caller keeps. */
function reportOrder(
	nodes: readonly FlowNode[],
	dropped: FlowNode,
	editing: FlowEditing,
): void {
	if (editing.onOrder === undefined) {
		return;
	}
	const column = nodes
		.filter(
			(node) => node.parentId === dropped.parentId && node.id !== dropped.id,
		)
		.map((node) => ({ id: node.id, y: node.position.y }));
	column.push({ id: dropped.id, y: dropped.position.y });
	column.sort((left, right) => left.y - right.y);
	editing.onOrder(
		dropped.parentId,
		column.map((node) => node.id),
	);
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
