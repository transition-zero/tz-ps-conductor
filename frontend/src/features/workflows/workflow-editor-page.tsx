import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { StoredWorkflow } from "@tz-ps-composer/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-composer/sdk/generated/model/workflowForm";
import type { WorkflowRefusal } from "@tz-ps-composer/sdk/generated/model/workflowRefusal";
import type { WorkflowRun } from "@tz-ps-composer/sdk/generated/model/workflowRun";
import type { WorkflowRunNodes } from "@tz-ps-composer/sdk/generated/model/workflowRunNodes";
import type { WorkflowStepDescription } from "@tz-ps-composer/sdk/generated/model/workflowStepDescription";
import type { WorkflowVariable } from "@tz-ps-composer/sdk/generated/model/workflowVariable";
import { type ReactNode, Suspense, useMemo, useState } from "react";
import { UndoButton, useUndoHistory } from "#/features/components/undo-history";
import { CopyButton } from "#/features/runs/copy-button";
import { RefreshFailed } from "#/features/runs/refresh-failed";
import { buildWorkflowFlow } from "#/features/workflow-runs/workflow-flow";
import { FlowGraph } from "#/lib/flow/flow-graph";
import { plural } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import { EditableText } from "#/ui/components/editable-text";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
	PageSection,
} from "#/ui/components/page-header";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "#/ui/components/resizable";
import { Skeleton } from "#/ui/components/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/ui/components/tabs";
import { DocumentRefusal } from "./document-refusal";
import { DraftVersionBanner } from "./draft-version-banner";
import { EditorRunStatus, editorRunQueryOptions } from "./editor-run";
import { RunVersionBanner } from "./run-version-banner";
import { RunWorkflowDialog } from "./run-workflow-dialog";
import { stepListQueryOptions } from "./step-list";
import { StepPalette } from "./step-palette";
import {
	buildStoredDraft,
	storedWorkflowQueryOptions,
} from "./stored-workflow";
import { useWorkflowCheck, type WorkflowCheckState } from "./workflow-check";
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
	orderNodes,
	removeNode,
	setChanges,
	setFinishedWhen,
	setKeyword,
} from "./workflow-edits";
import { listWorkflowGaps, type WorkflowGap } from "./workflow-gaps";
import { WorkflowNodePanel } from "./workflow-node-panel";
import { runNodesQueryOptions } from "./workflow-run-statuses";
import { SaveWorkflowButton } from "./workflow-save";
import { WorkflowVariablesPanel } from "./workflow-variables-panel";
import { WorkflowVersionsDialog } from "./workflow-versions-dialog";

// The draft of a workflow the project does not store yet.
export const NEW_WORKFLOW = "new";

const UNNAMED = "Unnamed workflow";

const STALE_CODE = "This code is the answer to an earlier draft.";
const NO_CODE_YET = "The check has not answered yet.";
const COPY_FAILED = "The code could not be copied.";
const GENERATED =
	"The editor writes this code from the graph. It is read-only.";
const CHECK_FAILED = "The check could not run, so there is no code to show.";

export function WorkflowEditorPage({
	project,
	name = NEW_WORKFLOW,
	runId,
	runVersionId,
}: {
	project: string;
	// The stored workflow the editor opens. The new-workflow route stores none, so its
	// draft lives in the browser until the first save.
	name?: string;
	// The run whose statuses the nodes show. The new-workflow route starts no run, so it
	// gives none; the Run dialog fills both.
	runId?: string;
	runVersionId?: string;
}) {
	const isStored = name !== NEW_WORKFLOW;
	const navigate = useNavigate();
	// The run the editor started, with the version it ran: a node is marked by a run of
	// another version only when the two are known to match.
	const [started, setStarted] = useState<WorkflowRun | undefined>(undefined);
	const [isRunOpen, setRunOpen] = useState(false);
	const [isVersionsOpen, setVersionsOpen] = useState(false);
	const [view, setView] = useState("graph");
	const stored = useQuery({
		...storedWorkflowQueryOptions(project, name),
		enabled: isStored,
	});
	const currentVersionId = stored.data?.version.version_id;
	// The first draft is held, not built on each render: a new object would start a check,
	// whose answer renders again, which would build another object and check for ever.
	const first = useMemo(
		() => buildFirstDraft(name, stored.data),
		[name, stored.data],
	);
	const draft = useWorkflowDraft(project, name) ?? first;
	const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
	const { data } = useQuery(stepListQueryOptions());
	const openRunId = started?.id ?? runId;
	const runRead = useQuery(editorRunQueryOptions(openRunId));
	const nodesRead = useQuery(runNodesQueryOptions(openRunId));
	const [passes, setPasses] = useState<Record<string, number>>({});
	// An edit during a run makes a new version, and the run carries on with its own, so the
	// statuses of a run of another version belong to steps that are no longer these. The
	// graph on screen is the draft, so the version to compare is the one the draft began on,
	// never the version the stored workflow has since reached.
	const openVersionId = draft.baseVersionId;
	const read = runRead.data;
	const openRunVersionId =
		read !== undefined && read.id === openRunId
			? read.workflow_version_id
			: (started?.workflow_version_id ?? runVersionId);
	const isRunOfThisVersion =
		openRunVersionId == null ||
		openVersionId === undefined ||
		openRunVersionId === openVersionId;
	const statuses = isRunOfThisVersion ? nodesRead.data : undefined;
	const descriptions = useMemo(
		() => byStepName(data?.items ?? []),
		[data?.items],
	);
	const checked = useWorkflowCheck(project, draft.workflow);
	const { check } = checked;
	// Each argument a step still needs, which the editor marks before a check answers.
	const gaps = useMemo(
		() => listWorkflowGaps(draft.workflow, descriptions),
		[draft.workflow, descriptions],
	);
	const history = useUndoHistory(
		`${project}/${name}`,
		draft,
		() => readWorkflowDraft(project, name) ?? first,
		(held) => writeWorkflowDraft(project, name, held),
	);
	const change = (next: WorkflowDraft) =>
		history.undoable(() => writeWorkflowDraft(project, name, next));
	// A save under another name stores the workflow under that name: a first save stores
	// the name the modeller gave, and a save of a stored workflow under a new name renames
	// it. Either way the workflow now lives at another route, so the editor moves there
	// with its draft.
	const keepSaved = (saved: StoredWorkflow) => {
		// The draft is read again here, not taken from the render that started the save: a
		// modeller edits while the save is in flight, and those edits are the draft now.
		// The version is not an edit either, so it goes in without the undo history.
		const held = readWorkflowDraft(project, name) ?? first;
		const kept = { ...held, baseVersionId: saved.version.version_id };
		if (isStored && saved.name === name) {
			writeWorkflowDraft(project, name, kept);
			return;
		}
		writeWorkflowDraft(project, name, undefined);
		writeWorkflowDraft(project, saved.name, kept);
		void navigate({
			to: "/projects/$project/workflows/$name",
			params: { project, name: saved.name },
		});
	};
	// The code wins, so a place whose node the change removed goes with it.
	const changeForm = (form: WorkflowForm) =>
		change({ ...draft, workflow: form });
	return (
		<>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{draft.workflow.name || UNNAMED}</PageHeaderTitle>
					{/* The shell hides a page title, so the name an editor edits goes in the
					    detail line the shell does show. */}
					<PageHeaderSubtitle>
						<EditableText
							value={draft.workflow.name}
							label="Name"
							placeholder="Name this workflow"
							commit={async (next) =>
								changeForm({ ...draft.workflow, name: next })
							}
						/>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					{runRead.data !== undefined && <EditorRunStatus run={runRead.data} />}
					{isStored && (
						<>
							<Button variant="outline" onClick={() => setVersionsOpen(true)}>
								Versions
							</Button>
							<Button variant="outline" onClick={() => setRunOpen(true)}>
								Run
							</Button>
						</>
					)}
					<SaveWorkflowButton
						isRefused={checked.check?.refusal != null || gaps.length > 0}
						isChanged={isChanged(draft.workflow, stored.data?.workflow)}
						project={project}
						name={isStored ? name : undefined}
						form={draft.workflow}
						baseVersionId={draft.baseVersionId}
						onSaved={(saved) => keepSaved(saved)}
					/>
				</PageHeaderActions>
			</PageHeader>
			<PageBody className="lg:overflow-hidden">
				{isStored && (
					<WorkflowVersionsDialog
						project={project}
						name={name}
						currentVersionId={currentVersionId}
						open={isVersionsOpen}
						onOpenChange={setVersionsOpen}
						onRestored={(restored) => keepSaved(restored)}
					/>
				)}
				{isStored && (
					<RunWorkflowDialog
						project={project}
						name={name}
						variables={stored.data?.workflow?.variables ?? []}
						stepKeys={listStepKeys(stored.data?.workflow ?? undefined)}
						isDraftChanged={isChanged(draft.workflow, stored.data?.workflow)}
						earlierRun={runRead.data}
						open={isRunOpen}
						onOpenChange={setRunOpen}
						onStarted={(run) => {
							setStarted(run);
							setRunOpen(false);
						}}
					/>
				)}
				<DocumentRefusal refusal={check?.refusal ?? undefined} />
				{openRunId !== undefined && (
					<RunVersionBanner
						runId={openRunId}
						runVersionId={openRunVersionId ?? undefined}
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
						writeWorkflowDraft(project, name, undefined);
						setSelectedId(undefined);
					}}
				/>
				<ResizablePanelGroup className="min-h-0 flex-1 gap-0">
					<ResizablePanel defaultSize="20" minSize="12" className="pr-4">
						<PageSection
							title="Steps"
							className="h-full min-h-0 overflow-y-auto"
						>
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
							>
								<PanelGroup name="Loops">
									<Button
										variant="outline"
										size="sm"
										className="justify-start"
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
								</PanelGroup>
								<PanelGroup name="Variables">
									<Suspense fallback={<Skeleton className="h-8 w-full" />}>
										<WorkflowVariablesPanel
											variables={draft.workflow.variables}
											onChange={(variables: WorkflowVariable[]) =>
												changeForm({ ...draft.workflow, variables })
											}
										/>
									</Suspense>
								</PanelGroup>
							</StepPalette>
						</PageSection>
					</ResizablePanel>
					<ResizableHandle withHandle />
					<ResizablePanel defaultSize="55" minSize="25" className="px-4">
						<Tabs
							value={view}
							onValueChange={(next) => setView(String(next))}
							className="flex h-full min-h-0 flex-col gap-2"
						>
							<div className="flex items-center justify-between gap-2">
								<TabsList variant="line">
									<TabsTrigger value="graph">Graph</TabsTrigger>
									<TabsTrigger value="code">Code</TabsTrigger>
								</TabsList>
								<div className="flex items-center gap-2">
									<p className="text-muted-foreground text-sm">
										{countChanges(draft)}
									</p>
									<UndoButton history={history} />
								</div>
							</div>
							<TabsContent
								value="graph"
								className="flex min-h-0 flex-1 flex-col"
							>
								<div className="min-h-[20rem] flex-1 rounded-md border lg:min-h-0">
									<EditorGraph
										draft={draft}
										descriptions={descriptions}
										statuses={statuses}
										selectedPasses={passes}
										onPass={(loopKey, pass) =>
											setPasses((held) => ({ ...held, [loopKey]: pass }))
										}
										selectedId={selectedId}
										onSelect={(id) => setSelectedId(readNodeId(id))}
										refusal={checked.check?.refusal ?? undefined}
										gaps={gaps}
										onOrder={(parentId, orderedIds) =>
											changeForm(
												orderNodes(draft.workflow, parentId, orderedIds),
											)
										}
									/>
								</div>
							</TabsContent>
							<TabsContent
								value="code"
								className="min-h-0 flex-1 overflow-auto"
							>
								<WorkflowCode checked={checked} />
							</TabsContent>
						</Tabs>
					</ResizablePanel>
					<ResizableHandle withHandle />
					<ResizablePanel defaultSize="25" minSize="15" className="pl-4">
						<PageSection
							title="Node"
							className="h-full min-h-0 overflow-y-auto"
						>
							<WorkflowNodePanel
								descriptions={descriptions}
								refusal={check?.refusal ?? undefined}
								gaps={gaps}
								node={
									selectedId === undefined
										? undefined
										: findNode(draft.workflow.steps, selectedId)
								}
								description={descriptionOf(draft, descriptions, selectedId)}
								variables={draft.workflow.variables}
								onKeyword={(name, value) =>
									selectedId !== undefined &&
									changeForm(
										setKeyword(draft.workflow, selectedId, name, value),
									)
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
								onLimitReached={(onLimit) =>
									selectedId !== undefined &&
									changeForm(
										changeNode(draft.workflow, selectedId, (node) =>
											node.kind === "loop_until"
												? { ...node, on_limit: onLimit }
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
					</ResizablePanel>
				</ResizablePanelGroup>
			</PageBody>
		</>
	);
}

/** A draft the project already stores needs no save, so the button rests. A workflow the
 * project stores none of is always a change. */
function isChanged(
	draft: WorkflowForm,
	stored: WorkflowForm | null | undefined,
): boolean {
	return stored == null || JSON.stringify(draft) !== JSON.stringify(stored);
}

/** A group of the Steps panel that the editor owns, drawn as the palette draws the
 * server's own groups. */
function PanelGroup({ name, children }: { name: string; children: ReactNode }) {
	return (
		<fieldset aria-label={name} className="flex flex-col gap-1">
			<p className="font-medium text-muted-foreground text-xs">{name}</p>
			{children}
		</fieldset>
	);
}

/** The code the fluent API writes for the draft, as the check answers it. The modeller
 * reads it and does not edit it: the graph is what they edit. */
function WorkflowCode({ checked }: { checked: WorkflowCheckState }) {
	return (
		<div className="flex flex-col gap-1">
			<p className="text-muted-foreground text-sm">{GENERATED}</p>
			{checked.code === undefined ? (
				<p className="text-muted-foreground text-sm">
					{checked.hasFailed ? CHECK_FAILED : NO_CODE_YET}
				</p>
			) : (
				<WrittenCode checked={checked} />
			)}
		</div>
	);
}

function WrittenCode({ checked }: { checked: WorkflowCheckState }) {
	return (
		<>
			<CopyButton
				className="self-start"
				text={checked.code ?? ""}
				failure={COPY_FAILED}
			/>
			{isOfAnEarlierDraft(checked) && (
				<p className="text-muted-foreground text-sm">{STALE_CODE}</p>
			)}
			<pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border bg-background p-3 text-xs">
				<code>{checked.code}</code>
			</pre>
		</>
	);
}

// A check that failed or refused the draft answers no code, so the code kept is older.
function isOfAnEarlierDraft({ check, hasFailed }: WorkflowCheckState): boolean {
	return hasFailed || check?.code == null;
}

function EditorGraph({
	draft,
	descriptions,
	statuses,
	selectedPasses,
	onPass,
	selectedId,
	onSelect,
	onOrder,
	refusal,
	gaps,
}: {
	draft: WorkflowDraft;
	descriptions: Record<string, WorkflowStepDescription>;
	statuses: WorkflowRunNodes | undefined;
	selectedPasses: Readonly<Record<string, number>>;
	onPass: (loopKey: string, pass: number) => void;
	selectedId: string | undefined;
	onSelect: (id: string | undefined) => void;
	onOrder: (parentId: string | undefined, orderedIds: string[]) => void;
	refusal: WorkflowRefusal | undefined;
	gaps: readonly WorkflowGap[];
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
				{ refusal, gaps },
			),
		[
			draft.workflow,
			descriptions,
			statuses,
			selectedPasses,
			onPass,
			refusal,
			gaps,
		],
	);
	return (
		<FlowGraph
			label={`Workflow ${draft.workflow.name}`}
			items={items}
			links={links}
			editing={{
				selectedId,
				onOrder,
				onSelect,
			}}
		/>
	);
}

const FINISHED_WHEN = ":finished-when";

/** The node of the form a graph node belongs to. A loop's stop test is drawn apart and
 * edited on the loop, so picking it picks the loop. Every other part the graph draws of
 * its own is no node of the form and anchors nothing. */
function readNodeId(id: string | undefined): string | undefined {
	return id?.endsWith(FINISHED_WHEN) === true
		? id.slice(0, -FINISHED_WHEN.length)
		: id;
}

/** A stored workflow opens on the form its code reads back into, at the version read. A
 * version whose code no longer reads back answers no form, so the editor opens empty. */
function buildFirstDraft(
	name: string,
	stored: StoredWorkflow | undefined,
): WorkflowDraft {
	if (stored?.workflow == null) {
		// The route segment of a new workflow is not a name a modeller chose.
		return buildEmptyDraft(name === NEW_WORKFLOW ? "" : name);
	}
	return buildStoredDraft(stored, stored.workflow);
}

/** Every key a run may stop after: each step of the form and each loop, and nothing
 * inside a loop. A key that names a step of a loop's body reads `loop/pass/step`, and the
 * editor knows no pass before the run starts, so a key of `loop/step` is one the server
 * refuses. */
function listStepKeys(form: WorkflowForm | undefined): string[] {
	return (form?.steps ?? [])
		.filter((node) => node.kind !== "finished_when")
		.map((node) => node.id);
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
