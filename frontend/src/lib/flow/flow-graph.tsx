import { type AriaLabelConfig, Controls, ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { type CSSProperties, useMemo, useState } from "react";
import { useTheme } from "#/ui/components/theme-provider";
import { toggleId, withExpansion } from "./flow-expansion";
import { type FlowItem, type FlowLink, layoutFlow } from "./flow-layout";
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

// The graph fills its parent, so the parent must have a height of its own.
export function FlowGraph({
	label,
	items,
	links,
}: {
	label: string;
	items: readonly FlowItem[];
	links?: readonly FlowLink[];
}) {
	const { resolvedTheme } = useTheme();
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const { nodes, edges } = useMemo(() => {
		const onToggle = (id: string) =>
			setExpandedIds((current) => toggleId(current, id));
		const expanded = withExpansion(items, { ids: expandedIds, onToggle });
		return layoutFlow(expanded, links);
	}, [items, links, expandedIds]);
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
			nodesDraggable={false}
			nodesConnectable={false}
			elementsSelectable={false}
			edgesFocusable={false}
			zoomOnScroll={false}
			zoomOnDoubleClick={false}
			preventScrolling={false}
			ariaLabelConfig={READ_ONLY_LABELS}
		>
			<Controls showInteractive={false} />
		</ReactFlow>
	);
}
