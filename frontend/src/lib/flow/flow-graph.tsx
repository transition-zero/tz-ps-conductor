import {
	type AriaLabelConfig,
	Controls,
	type NodeChange,
	ReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { type CSSProperties, useMemo, useState } from "react";
import { useTheme } from "#/ui/components/theme-provider";
import { toggleId, withExpansion } from "./flow-expansion";
import {
	type FlowEditing,
	type FlowItem,
	type FlowLink,
	type FlowNode,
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
	return (
		<ReactFlow
			aria-label={label}
			nodes={nodes}
			edges={edges}
			nodeTypes={NODE_TYPES}
			colorMode={resolvedTheme}
			style={THEME}
			fitView
			fitViewOptions={FIT_VIEW}
			minZoom={0.25}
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
			onPaneClick={
				editing === undefined ? undefined : () => editing.onSelect(undefined)
			}
			ariaLabelConfig={isEditable ? undefined : READ_ONLY_LABELS}
		>
			<Controls showInteractive={false} />
		</ReactFlow>
	);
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
