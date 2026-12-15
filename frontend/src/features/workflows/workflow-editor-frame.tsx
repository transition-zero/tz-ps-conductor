import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import {
	type CSSProperties,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import {
	DESIGNER_WIDTH_MIN,
	DOCK_WIDTH_DEFAULT,
	DOCK_WIDTH_MIN,
} from "@/features/workflows/constants";
import { findNode, holdsFunctions } from "@/features/workflows/form";
import { useEditedSlot } from "@/features/workflows/use-edited-slot";
import { useFollowWorkflowRename } from "@/features/workflows/use-follow-workflow-rename";
import { useSaveWorkflow } from "@/features/workflows/use-save-workflow";
import { useShownWorkflow } from "@/features/workflows/use-shown-workflow";
import { useViewedForm } from "@/features/workflows/use-viewed-form";
import {
	useWorkflowCheck,
	type WorkflowCheckState,
} from "@/features/workflows/use-workflow-check";
import { useWorkflowDockWidth } from "@/features/workflows/use-workflow-dock-width";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowLeaveGuard } from "@/features/workflows/use-workflow-leave-guard";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowProblems } from "@/features/workflows/use-workflow-problems";
import { useWorkflowRunEnded } from "@/features/workflows/use-workflow-run-ended";
import { useWorkflowRunFollow } from "@/features/workflows/use-workflow-run-follow";
import { useWorkflowRuns } from "@/features/workflows/use-workflow-runs";
import {
	handoverOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";
import { useWorkflowStaleSteps } from "@/features/workflows/use-workflow-stale-steps";
import { useWorkflowView } from "@/features/workflows/use-workflow-view";
import { workflowsAvailable } from "@/features/workflows/utils";
import { WorkflowBar } from "@/features/workflows/workflow-bar";
import { WorkflowCanvas } from "@/features/workflows/workflow-canvas";
import { WorkflowCodePane } from "@/features/workflows/workflow-code-pane";
import { WorkflowDock } from "@/features/workflows/workflow-dock";
import { WorkflowEditorNotice } from "@/features/workflows/workflow-editor-notice";
import { WorkflowFunctionsBanner } from "@/features/workflows/workflow-functions-banner";
import { WorkflowLeaveDialog } from "@/features/workflows/workflow-leave-dialog";
import { WorkflowNewerVersionBanner } from "@/features/workflows/workflow-newer-version-banner";
import { WorkflowNotFound } from "@/features/workflows/workflow-not-found";
import { WorkflowOutputPane } from "@/features/workflows/workflow-output-pane";
import { WorkflowProblemsProvider } from "@/features/workflows/workflow-problems-provider";
import {
	forgetRenamesFollowedTo,
	isFollowedRename,
} from "@/features/workflows/workflow-renames";
import { WorkflowRunBanner } from "@/features/workflows/workflow-run-banner";
import { WorkflowRunProvider } from "@/features/workflows/workflow-run-provider";
import { WorkflowRunSteps } from "@/features/workflows/workflow-run-steps";
import { WorkflowRunUnread } from "@/features/workflows/workflow-run-unread";
import { WorkflowRunsTab } from "@/features/workflows/workflow-runs-tab";
import { WorkflowStepPane } from "@/features/workflows/workflow-step-pane";
import { WorkflowVersionBanner } from "@/features/workflows/workflow-version-banner";
import { WorkflowVersionUnread } from "@/features/workflows/workflow-version-unread";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/ui/resizable";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

const NO_STALE: ReadonlyMap<string, string> = new Map();

export function WorkflowEditorFrame() {
	const { t } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const opens = routeApi.useRouteContext({
		select: (context) => context.opens,
	});
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	useFollowWorkflowRename(project, workflow, opens);
	const isHandedOver = useWorkflowSaved(
		(state) => handoverOf(state.handovers, project, workflow) !== undefined,
	);
	const body = JSON.stringify([project, workflow, opens]);
	// A create opens its stored workflow in the same editor, so nothing being typed is lost.
	// A count, not the body: a name a rename left can open another workflow, whose body
	// would then match the key the followed editor kept.
	const [mounted, setMounted] = useState({ body, key: 0, isHandedOver });
	if (mounted.body !== body) {
		const isCreated =
			mounted.isHandedOver &&
			opens === "stored" &&
			mounted.body === JSON.stringify([project, workflow, "draft"]);
		// A rename keeps the editor too, so the run it shows keeps its passes and outputs.
		const [, was] = JSON.parse(mounted.body) as [string, string, string];
		const isRenamed =
			mounted.body === JSON.stringify([project, was, opens]) &&
			isFollowedRename({
				project,
				from: was,
				to: workflow,
				isDraft: opens === "draft",
			});
		setMounted({
			body,
			key: isCreated || isRenamed ? mounted.key : mounted.key + 1,
			isHandedOver,
		});
	} else if (isHandedOver && !mounted.isHandedOver)
		setMounted({ ...mounted, isHandedOver });
	useEffect(
		() => forgetRenamesFollowedTo(project, workflow, opens === "draft"),
		[project, workflow, opens],
	);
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
	const navigate = routeApi.useNavigate();
	const step = routeApi.useSearch({ select: (search) => search.step });
	const version = routeApi.useSearch({ select: (search) => search.version });
	const run = routeApi.useSearch({ select: (search) => search.run });
	const view = useWorkflowView();
	const isReadOnly = view.kind !== "editing";
	const viewedForm = useViewedForm(view);
	const saved = useWorkflowDockWidth((state) => state.width);
	const dock = useRef<PanelImperativeHandle | null>(null);
	const slot = useEditedSlot(project, workflow, opens);
	const shown = useShownWorkflow(project, workflow, slot);
	const form = shown?.form;
	const viewed = view.kind === "version" ? view.stored : undefined;
	const graph = view.kind === "run" ? view.graph : undefined;
	const shownForm = isReadOnly ? viewedForm : form;
	// The code may still be an older form's, which holds a step the form no longer does.
	const marked =
		step === undefined ||
		(isReadOnly
			? shownForm != null && findNode(shownForm, step) !== undefined
			: form == null || findNode(form, step) !== undefined)
			? step
			: undefined;
	const check = useWorkflowCheck(project, shown?.form ?? null, shown?.stored);
	const viewedStored = viewed ?? graph;
	// A version's or a run's code is stored, so no check runs for it.
	const viewedCheck: WorkflowCheckState = {
		refusal: null,
		code: viewedStored?.code,
		isCodeCurrent: true,
		isStoredCode: viewedStored !== undefined,
		hasFailed: false,
		isChecking: false,
		retry: () => {},
	};
	const current = shown?.stored?.version.version_id;
	const isIgnoredVersion =
		version !== undefined &&
		(view.kind === "run" ||
			(!isReadOnly && (opens === "draft" || current !== undefined)));
	const isIgnoredRun = run !== undefined && opens === "draft";
	useEffect(() => {
		if (isIgnoredVersion || isIgnoredRun)
			void navigate({
				search: (prev) => ({
					...prev,
					...(isIgnoredVersion && { version: undefined }),
					...(isIgnoredRun && { run: undefined }),
				}),
				replace: true,
			});
	}, [isIgnoredVersion, isIgnoredRun, navigate]);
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
	const runs = useWorkflowRuns(
		project,
		workflow,
		opens === "stored",
		view.kind === "run" ? view.runId : undefined,
	);
	useWorkflowRunEnded(workflow, runs);
	const isRunView = view.kind === "run";
	const { ran, stale } = useWorkflowStaleSteps(
		project,
		workflow,
		isReadOnly ? null : (form ?? null),
		isRunView ? undefined : runs.shown,
	);
	const runContext = useMemo(
		() =>
			isRunView
				? {
						...runs,
						form: viewedForm,
						ran: viewedForm,
						drawsStatuses: true,
						stale: NO_STALE,
					}
				: {
						...runs,
						form: form ?? null,
						ran,
						drawsStatuses: !isReadOnly,
						stale,
					},
		[runs, form, ran, isReadOnly, stale, isRunView, viewedForm],
	);
	useWorkflowRunFollow(
		isRunView ? { ...runContext, drawsStatuses: false } : runContext,
	);
	const shownRunId = runs.shown?.id;
	useEffect(() => {
		useWorkflowPasses.getState().showRun(shownRunId);
	}, [shownRunId]);
	useEffect(
		() => () => useWorkflowPasses.setState(useWorkflowPasses.getInitialState()),
		[],
	);
	const unreadable = (stored: StoredWorkflow) => (
		<div className="flex h-full">
			<WorkflowEditorNotice>
				<h2 className="font-medium">{t`This workflow cannot be shown as steps.`}</h2>
				{stored.unreadable_reason !== null && (
					<p className="text-sm text-foreground-secondary">
						{stored.unreadable_reason}
					</p>
				)}
			</WorkflowEditorNotice>
		</div>
	);
	// The route found the draft, so it has been discarded since, here or in another tab.
	if (opens === "draft" && shown === undefined) return <WorkflowNotFound />;
	return (
		<WorkflowRunProvider value={runContext}>
			<WorkflowProblemsProvider
				problems={isReadOnly ? [] : problems}
				check={isReadOnly || shown?.form == null ? undefined : check}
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
						form={shownForm}
						draftForm={form}
						isReadOnly={isReadOnly}
						viewedRun={view.kind === "run" ? { step: marked } : undefined}
						viewedVersionId={
							view.kind === "version" ? view.versionId : undefined
						}
					/>
					{opens === "stored" && !isReadOnly && (
						<WorkflowNewerVersionBanner project={project} workflow={workflow} />
					)}
					{!isReadOnly && form != null && holdsFunctions(form) && (
						<WorkflowFunctionsBanner />
					)}
					{view.kind === "version" && <WorkflowVersionBanner view={view} />}
					{view.kind === "run" && <WorkflowRunBanner view={view} />}
					<ResizablePanelGroup
						orientation="horizontal"
						className="min-h-0 flex-1"
						onLayoutChanged={(_, meta) => {
							const size = dock.current?.getSize();
							if (!meta.isUserInteraction || !size) return;
							useWorkflowDockWidth.setState({
								width: Math.round(size.inPixels),
							});
						}}
					>
						<ResizablePanel
							id="designer"
							minSize={DESIGNER_WIDTH_MIN}
							className="min-w-0 bg-background"
						>
							{view.kind === "run" ? (
								view.run === undefined || viewedForm === null ? (
									<WorkflowRunUnread view={view} />
								) : (
									<WorkflowCanvas form={viewedForm} />
								)
							) : view.kind === "version" ? (
								viewed === undefined ? (
									<WorkflowVersionUnread view={view} />
								) : viewed.workflow === null ? (
									unreadable(viewed)
								) : (
									<WorkflowCanvas form={viewed.workflow} />
								)
							) : shown?.form === null ? (
								unreadable(shown.stored)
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
								defaultTab={
									view.kind !== "run" &&
									(view.kind === "version" ? viewed?.workflow : shown?.form) ===
										null
										? "code"
										: "output"
								}
								output={
									view.kind === "run" && view.unreadable !== undefined ? (
										<WorkflowRunSteps detail={view.unreadable} />
									) : (
										<WorkflowOutputPane
											selected={marked}
											isReadOnly={view.kind === "version"}
										/>
									)
								}
								runs={
									<WorkflowRunsTab showsActions={view.kind !== "version"} />
								}
								step={
									<WorkflowStepPane
										form={(isReadOnly ? viewedForm : shown?.form) ?? null}
										selected={step}
									/>
								}
								code={
									view.kind === "run" && view.unreadable !== undefined ? (
										<div className="grid gap-1 p-4 text-sm">
											<p className="font-medium">{t`The run's code cannot be read.`}</p>
											<p className="text-foreground-secondary">
												{view.unreadable}
											</p>
										</div>
									) : view.kind === "run" &&
										graph === undefined &&
										(view.isError || view.isNotFound) ? (
										<WorkflowRunUnread view={view} />
									) : view.kind === "version" &&
										viewed === undefined &&
										(view.isError || view.isNotFound) ? (
										<WorkflowVersionUnread view={view} />
									) : (
										<WorkflowCodePane
											check={isReadOnly ? viewedCheck : check}
											fileName={`${workflow.replaceAll("-", "_")}.py`}
											isDraft={
												!isReadOnly &&
												(opens === "draft" || (isEdited && form != null))
											}
											selectedStep={marked}
										/>
									)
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
		</WorkflowRunProvider>
	);
}
