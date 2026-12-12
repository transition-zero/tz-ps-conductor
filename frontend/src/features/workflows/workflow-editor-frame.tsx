import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import {
	DESIGNER_WIDTH_MIN,
	DOCK_WIDTH_DEFAULT,
	DOCK_WIDTH_MIN,
} from "@/features/workflows/constants";
import { findNode } from "@/features/workflows/form";
import { useEditedSlot } from "@/features/workflows/use-edited-slot";
import { useSaveWorkflow } from "@/features/workflows/use-save-workflow";
import { useShownWorkflow } from "@/features/workflows/use-shown-workflow";
import { useWorkflowCheck } from "@/features/workflows/use-workflow-check";
import { useWorkflowDockWidth } from "@/features/workflows/use-workflow-dock-width";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowLeaveGuard } from "@/features/workflows/use-workflow-leave-guard";
import { useWorkflowProblems } from "@/features/workflows/use-workflow-problems";
import {
	handoverOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";
import { workflowsAvailable } from "@/features/workflows/utils";
import { WorkflowBar } from "@/features/workflows/workflow-bar";
import { WorkflowCanvas } from "@/features/workflows/workflow-canvas";
import { WorkflowCodePane } from "@/features/workflows/workflow-code-pane";
import { WorkflowDock } from "@/features/workflows/workflow-dock";
import { WorkflowEditorNotice } from "@/features/workflows/workflow-editor-notice";
import { WorkflowLeaveDialog } from "@/features/workflows/workflow-leave-dialog";
import { WorkflowNewerVersionBanner } from "@/features/workflows/workflow-newer-version-banner";
import { WorkflowNotFound } from "@/features/workflows/workflow-not-found";
import { WorkflowProblemsProvider } from "@/features/workflows/workflow-problems-provider";
import { WorkflowStepPane } from "@/features/workflows/workflow-step-pane";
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
	const isHandedOver = useWorkflowSaved(
		(state) => handoverOf(state.handovers, project, workflow) !== undefined,
	);
	const body = JSON.stringify([project, workflow, opens]);
	// A create opens its stored workflow in the same editor, so nothing being typed is lost.
	const [mounted, setMounted] = useState({ body, key: body, isHandedOver });
	if (mounted.body !== body) {
		const isCreated =
			mounted.isHandedOver &&
			opens === "stored" &&
			mounted.body === JSON.stringify([project, workflow, "draft"]);
		setMounted({ body, key: isCreated ? mounted.key : body, isHandedOver });
	} else if (isHandedOver && !mounted.isHandedOver)
		setMounted({ ...mounted, isHandedOver });
	useEffect(
		() => () => {
			const { handovers, forget, endHandover } = useWorkflowSaved.getState();
			forget(project, workflow);
			// A create still moving the draft ends its own handover, which an editor reopened
			// on the draft meanwhile needs.
			if (handoverOf(handovers, project, workflow) !== "moving")
				endHandover(project, workflow);
		},
		[project, workflow],
	);
	if (!workflowsAvailable(capabilities.data))
		return (
			<WorkflowEditorNotice>
				<h1 className="font-medium">{t`Workflows are not available here`}</h1>
				<p className="text-sm text-foreground-secondary">
					{capabilities.data?.workflow_runs.detail}
				</p>
			</WorkflowEditorNotice>
		);
	return (
		<EditorBody
			key={mounted.key}
			project={project}
			workflow={workflow}
			opens={opens}
		/>
	);
}

function EditorBody({
	project,
	workflow,
	opens,
}: {
	project: string;
	workflow: string;
	opens: "draft" | "stored";
}) {
	const { t } = useLingui();
	const step = routeApi.useSearch({ select: (search) => search.step });
	const saved = useWorkflowDockWidth((state) => state.width);
	const dock = useRef<PanelImperativeHandle | null>(null);
	const slot = useEditedSlot(project, workflow, opens);
	const shown = useShownWorkflow(project, workflow, slot);
	const form = shown?.form;
	// The code may still be an older form's, which holds a step the form no longer does.
	const marked =
		step === undefined || form == null || findNode(form, step) !== undefined
			? step
			: undefined;
	const check = useWorkflowCheck(project, shown?.form ?? null, shown?.stored);
	const { saveProblems } = useSaveWorkflow();
	const leaving = useWorkflowLeaveGuard(project, workflow, opens);
	const problems = useWorkflowProblems(
		shown?.form ?? null,
		check,
		saveProblems,
	);
	const isEdited = useWorkflowDrafts(
		(state) =>
			(workflowDraftOf(state.drafts, project, workflow, slot)?.edits ?? 0) > 0,
	);
	// The route found the draft, so it has been discarded since, here or in another tab.
	if (opens === "draft" && shown === undefined) return <WorkflowNotFound />;
	return (
		<WorkflowProblemsProvider
			problems={problems}
			check={shown?.form == null ? undefined : check}
		>
			<div
				style={
					{
						"--workflow-height": "calc(100svh - var(--shell-height))",
					} as CSSProperties
				}
				className="flex h-(--workflow-height) min-h-0 flex-col"
			>
				<WorkflowBar
					project={project}
					workflow={workflow}
					opens={opens}
					form={form}
				/>
				{opens === "stored" && (
					<WorkflowNewerVersionBanner project={project} workflow={workflow} />
				)}
				<ResizablePanelGroup
					orientation="horizontal"
					className="min-h-0 flex-1"
					onLayoutChanged={(_, meta) => {
						const size = dock.current?.getSize();
						if (!meta.isUserInteraction || !size) return;
						useWorkflowDockWidth.setState({ width: Math.round(size.inPixels) });
					}}
				>
					<ResizablePanel
						id="designer"
						minSize={DESIGNER_WIDTH_MIN}
						className="min-w-0 bg-background"
					>
						{shown?.form === null ? (
							<div className="flex h-full">
								<WorkflowEditorNotice>
									<h2 className="font-medium">{t`This workflow cannot be shown as steps.`}</h2>
									{shown.stored.unreadable_reason !== null && (
										<p className="text-sm text-foreground-secondary">
											{shown.stored.unreadable_reason}
										</p>
									)}
								</WorkflowEditorNotice>
							</div>
						) : (
							shown !== undefined && <WorkflowCanvas form={shown.form} />
						)}
					</ResizablePanel>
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
						<WorkflowDock
							defaultTab={shown?.form === null ? "code" : "output"}
							step={
								<WorkflowStepPane form={shown?.form ?? null} selected={step} />
							}
							code={
								<WorkflowCodePane
									check={check}
									fileName={`${workflow.replaceAll("-", "_")}.py`}
									isDraft={opens === "draft" || (isEdited && form != null)}
									selectedStep={marked}
								/>
							}
						/>
					</ResizablePanel>
				</ResizablePanelGroup>
			</div>
			<WorkflowLeaveDialog
				open={leaving.isAsking}
				edits={leaving.edits}
				onStay={leaving.stay}
				onLeave={() => void leaving.leave()}
			/>
		</WorkflowProblemsProvider>
	);
}
