import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-composer/sdk/generated/model/workflowForm";
import type { WorkflowRunNodes } from "@tz-ps-composer/sdk/generated/model/workflowRunNodes";
import type { WorkflowStepDescription } from "@tz-ps-composer/sdk/generated/model/workflowStepDescription";
import type { WorkflowVariable } from "@tz-ps-composer/sdk/generated/model/workflowVariable";
import { useMemo, useState } from "react";
import { UndoButton, useUndoHistory } from "#/features/components/undo-history";
import { RefreshFailed } from "#/features/runs/refresh-failed";
import { buildWorkflowFlow } from "#/features/workflow-runs/workflow-flow";
import { FlowGraph } from "#/lib/flow/flow-graph";
import type { FlowPlace } from "#/lib/flow/flow-layout";
import { plural } from "#/lib/format-number";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
	PageHeaderTitle,
	PageSection,
} from "#/ui/components/page-header";
import { DraftVersionBanner } from "./draft-version-banner";
import { RunVersionBanner } from "./run-version-banner";
import { stepListQueryOptions } from "./step-list";
import { StepPalette } from "./step-palette";
import {
	buildEmptyDraft,
	readWorkflowDraft,
	useWorkflowDraft,
	type WorkflowDraft,
	writeWorkflowDraft,
} from "./workflow-draft-store";
import {
	addNode,
	buildLoopNode,
	buildStepNode,
	changeNode,
	findNode,
	removeNode,
	setChanges,
	setFinishedWhen,
	setKeyword,
} from "./workflow-edits";
import { reconcileLayout } from "./workflow-layout";
import { WorkflowNodePanel } from "./workflow-node-panel";
import { runNodesQueryOptions } from "./workflow-run-statuses";
import { WorkflowVariablesPanel } from "./workflow-variables-panel";

// The one workflow a project can hold a draft of until milestone 4 stores workflows.
export const NEW_WORKFLOW = "new";

const NO_SAVE =
	"The editor keeps this workflow in the browser alone. Saving it to the project needs the workflow store of milestone 4.";

export function WorkflowEditorPage({
	project,
	currentVersionId,
	runId,
	runVersionId,
}: {
	project: string;
	// The version the stored workflow is at. The new-workflow route has none, so the
	// banner stays silent there; #1993's route for a stored workflow fills it.
	currentVersionId?: string;
	// The run whose statuses the nodes show. The new-workflow route starts no run, so it
	// gives none; the Run dialog of milestone 5 fills both.
	runId?: string;
	runVersionId?: string;
}) {
	const draft =
		useWorkflowDraft(project, NEW_WORKFLOW) ?? buildEmptyDraft(NEW_WORKFLOW);
	const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
	const { data } = useQuery(stepListQueryOptions());
	const nodesRead = useQuery(runNodesQueryOptions(runId));
	const [passes, setPasses] = useState<Record<string, number>>({});
	// An edit during a run makes a new version, and the run carries on with its own, so the
	// statuses of a run of another version belong to steps that are no longer these. The
	// graph on screen is the draft, so the version to compare is the one the draft began on,
	// never the version the stored workflow has since reached.
	const openVersionId = draft.baseVersionId;
	const isRunOfThisVersion =
		runVersionId === undefined ||
		openVersionId === undefined ||
		runVersionId === openVersionId;
	const statuses = isRunOfThisVersion ? nodesRead.data : undefined;
	const descriptions = useMemo(
		() => byStepName(data?.items ?? []),
		[data?.items],
	);
	const history = useUndoHistory(
		`${project}/${NEW_WORKFLOW}`,
		draft,
		() => readWorkflowDraftOrEmpty(project),
		(held) => writeWorkflowDraft(project, NEW_WORKFLOW, held),
	);
	const change = (next: WorkflowDraft) =>
		history.undoable(() => writeWorkflowDraft(project, NEW_WORKFLOW, next));
	// The code wins, so a place whose node the change removed goes with it.
	const changeForm = (form: WorkflowForm) =>
		change({
			...draft,
			workflow: form,
			layout: reconcileLayout(form, draft.layout),
		});
	return (
		<>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{draft.workflow.name}</PageHeaderTitle>
				</PageHeaderHeading>
			</PageHeader>
			<PageBody>
				{runId !== undefined && (
					<RunVersionBanner
						runId={runId}
						runVersionId={runVersionId}
						currentVersionId={openVersionId}
					/>
				)}
				{statuses !== undefined && (
					<RefreshFailed reads={[nodesRead]}>
						The statuses could not be refreshed. They show the last answer.
					</RefreshFailed>
				)}
				<DraftVersionBanner
					draftVersionId={draft.baseVersionId}
					currentVersionId={currentVersionId}
					onKeep={() => change({ ...draft, baseVersionId: currentVersionId })}
					onDiscard={() => {
						writeWorkflowDraft(project, NEW_WORKFLOW, undefined);
						setSelectedId(undefined);
					}}
				/>
				<Alert>
					<AlertDescription>{NO_SAVE}</AlertDescription>
				</Alert>
				<div className="grid gap-4 lg:grid-cols-[16rem_1fr_20rem]">
					<PageSection title="Steps">
						<StepPalette
							onAdd={(step) =>
								changeForm(
									addNode(
										draft.workflow,
										buildStepNode(draft.workflow, step.name),
										selectedId,
									),
								)
							}
						/>
						<Button
							variant="outline"
							size="sm"
							className="self-start"
							onClick={() =>
								changeForm(
									addNode(
										draft.workflow,
										buildLoopNode(draft.workflow),
										selectedId,
									),
								)
							}
						>
							Add a loop
						</Button>
						<p className="font-medium text-sm">Variables</p>
						<WorkflowVariablesPanel
							variables={draft.workflow.variables}
							onChange={(variables: WorkflowVariable[]) =>
								changeForm({ ...draft.workflow, variables })
							}
						/>
					</PageSection>
					<PageSection
						title="Graph"
						actions={
							<div className="flex items-center gap-2">
								<p className="text-muted-foreground text-sm">
									{countChanges(draft)}
								</p>
								<UndoButton history={history} />
							</div>
						}
					>
						<div className="h-[32rem] rounded-md border">
							<EditorGraph
								draft={draft}
								descriptions={descriptions}
								statuses={statuses}
								selectedPasses={passes}
								onPass={(loopKey, pass) =>
									setPasses((held) => ({ ...held, [loopKey]: pass }))
								}
								selectedId={selectedId}
								onSelect={setSelectedId}
								onMove={(id, place) =>
									change({ ...draft, layout: { ...draft.layout, [id]: place } })
								}
							/>
						</div>
					</PageSection>
					<PageSection title="Node">
						<WorkflowNodePanel
							node={
								selectedId === undefined
									? undefined
									: findNode(draft.workflow.steps, selectedId)
							}
							description={descriptionOf(draft, descriptions, selectedId)}
							variables={draft.workflow.variables}
							onKeyword={(name, value) =>
								selectedId !== undefined &&
								changeForm(setKeyword(draft.workflow, selectedId, name, value))
							}
							onChanges={(declared, value) =>
								selectedId !== undefined &&
								changeForm(
									setChanges(draft.workflow, selectedId, declared, value),
								)
							}
							onInput={(value) =>
								selectedId !== undefined &&
								changeForm(
									changeNode(draft.workflow, selectedId, (node) =>
										node.kind === "step" ? { ...node, input: value } : node,
									),
								)
							}
							onFinishedWhen={(stepId) =>
								selectedId !== undefined &&
								changeForm(
									setFinishedWhen(
										draft.workflow,
										selectedId,
										{ $output: stepId, attributes: ["is_feasible"] },
										{ $output: stepId, attributes: ["network"] },
									),
								)
							}
							onPasses={(value) =>
								selectedId !== undefined &&
								changeForm(
									changeNode(draft.workflow, selectedId, (node) =>
										node.kind === "loop_until"
											? { ...node, max_passes: value }
											: node,
									),
								)
							}
							onRemove={() => {
								if (selectedId !== undefined) {
									changeForm(removeNode(draft.workflow, selectedId));
									setSelectedId(undefined);
								}
							}}
						/>
					</PageSection>
				</div>
			</PageBody>
		</>
	);
}

function EditorGraph({
	draft,
	descriptions,
	statuses,
	selectedPasses,
	onPass,
	selectedId,
	onSelect,
	onMove,
}: {
	draft: WorkflowDraft;
	descriptions: Record<string, WorkflowStepDescription>;
	statuses: WorkflowRunNodes | undefined;
	selectedPasses: Readonly<Record<string, number>>;
	onPass: (loopKey: string, pass: number) => void;
	selectedId: string | undefined;
	onSelect: (id: string | undefined) => void;
	onMove: (id: string, place: FlowPlace) => void;
}) {
	const { items, links } = useMemo(
		() =>
			buildWorkflowFlow(
				draft.workflow,
				descriptions,
				statuses && {
					nodes: statuses,
					selected: selectedPasses,
					onSelect: onPass,
				},
			),
		[draft.workflow, descriptions, statuses, selectedPasses, onPass],
	);
	return (
		<FlowGraph
			label={`Workflow ${draft.workflow.name}`}
			items={items}
			links={links}
			editing={{
				places: draft.layout,
				selectedId,
				onMove,
				onSelect,
			}}
		/>
	);
}

function readWorkflowDraftOrEmpty(project: string): WorkflowDraft {
	return (
		readWorkflowDraft(project, NEW_WORKFLOW) ?? buildEmptyDraft(NEW_WORKFLOW)
	);
}

function byStepName(
	steps: readonly WorkflowStepDescription[],
): Record<string, WorkflowStepDescription> {
	return Object.fromEntries(steps.map((step) => [step.name, step]));
}

function descriptionOf(
	draft: WorkflowDraft,
	descriptions: Record<string, WorkflowStepDescription>,
	selectedId: string | undefined,
): WorkflowStepDescription | undefined {
	if (selectedId === undefined) {
		return undefined;
	}
	const node = findNode(draft.workflow.steps, selectedId);
	return node?.kind === "step" ? descriptions[node.step] : undefined;
}

function countChanges(draft: WorkflowDraft): string {
	const nodes = draft.workflow.steps.length;
	return nodes === 0 ? "Empty" : `Draft · ${plural(nodes, "node")}`;
}
