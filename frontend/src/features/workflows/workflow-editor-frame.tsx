import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { type CSSProperties, useRef } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import {
	DESIGNER_WIDTH_MIN,
	DOCK_WIDTH_DEFAULT,
	DOCK_WIDTH_MIN,
} from "@/features/workflows/constants";
import { useWorkflowDockWidth } from "@/features/workflows/use-workflow-dock-width";
import { WorkflowBar } from "@/features/workflows/workflow-bar";
import { WorkflowDock } from "@/features/workflows/workflow-dock";
import { WorkflowEditorNotice } from "@/features/workflows/workflow-editor-notice";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/ui/resizable";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export function WorkflowEditorFrame() {
	const { t } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const opens = routeApi.useRouteContext({
		select: (context) => context.opens,
	});
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const saved = useWorkflowDockWidth((state) => state.width);
	const designer = useRef<PanelImperativeHandle | null>(null);
	const dock = useRef<PanelImperativeHandle | null>(null);
	const unavailable = capabilities.data?.workflow_runs;
	if (unavailable?.is_available === false)
		return (
			<WorkflowEditorNotice>
				<h1 className="font-medium">{t`Workflows are not available here`}</h1>
				<p className="text-sm text-foreground-secondary">
					{unavailable.detail}
				</p>
			</WorkflowEditorNotice>
		);
	return (
		<div
			style={
				{
					"--workflow-height": "calc(100svh - var(--shell-height))",
				} as CSSProperties
			}
			className="flex h-(--workflow-height) min-h-0 flex-col"
		>
			<WorkflowBar project={project} workflow={workflow} opens={opens} />
			<ResizablePanelGroup
				orientation="horizontal"
				className="min-h-0 flex-1"
				onLayoutChanged={(layout, meta) => {
					const share = layout.dock;
					const designerSize = designer.current?.getSize();
					const dockSize = dock.current?.getSize();
					if (!meta.isUserInteraction || share === undefined) return;
					if (!designerSize || !dockSize) return;
					useWorkflowDockWidth.setState({
						width: Math.round(
							(share / 100) * (designerSize.inPixels + dockSize.inPixels),
						),
					});
				}}
			>
				<ResizablePanel
					id="designer"
					panelRef={designer}
					minSize={DESIGNER_WIDTH_MIN}
					className="min-w-0 bg-background"
				/>
				<ResizableHandle
					withHandle
					aria-label={t`Resize dock`}
					className="w-3 bg-transparent"
				/>
				<ResizablePanel
					id="dock"
					panelRef={dock}
					defaultSize={saved ?? DOCK_WIDTH_DEFAULT}
					minSize={DOCK_WIDTH_MIN}
					groupResizeBehavior="preserve-pixel-size"
					className="flex min-w-0"
					style={{ overflow: "hidden" }}
				>
					<WorkflowDock />
				</ResizablePanel>
			</ResizablePanelGroup>
		</div>
	);
}
