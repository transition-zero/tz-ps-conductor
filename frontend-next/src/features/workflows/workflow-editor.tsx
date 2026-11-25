import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, notFound } from "@tanstack/react-router";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { EditorDock } from "@/features/workflows/editor-dock";
import { EditorToolbar } from "@/features/workflows/editor-toolbar";
import {
	FUNCTION_OWNER,
	findNode,
	listIds,
	listOwners,
	readFunctions,
} from "@/features/workflows/form";
import {
	describeFunctions,
	FUNCTION_STEP,
	fromWireForm,
} from "@/features/workflows/functions";
import { buildColumn } from "@/features/workflows/layout";
import { findPassPlace } from "@/features/workflows/place";
import { RunAnnouncer } from "@/features/workflows/run-announcer";
import { RunValuesDialog } from "@/features/workflows/run-values-dialog";
import {
	storedWorkflowQueryOptions,
	workflowVersionQueryOptions,
} from "@/features/workflows/runs";
import { stepListQueryOptions } from "@/features/workflows/steps";
import {
	EditorContext,
	type EditorValue,
} from "@/features/workflows/use-editor";
import { useEditorShortcuts } from "@/features/workflows/use-editor-shortcuts";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { useFolds } from "@/features/workflows/use-folds";
import {
	readFollowedStep,
	useFollowScroll,
} from "@/features/workflows/use-followed-step";
import { useRunActions } from "@/features/workflows/use-run-actions";
import { useShownRun } from "@/features/workflows/use-shown-run";
import { useWorkflowCheck } from "@/features/workflows/use-workflow-check";
import {
	buildDraftKey,
	useWorkflowDraft,
} from "@/features/workflows/use-workflow-draft";
import { WorkflowCanvas } from "@/features/workflows/workflow-canvas";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

// The shell's top bar is 3rem; the editor fills the rest of the window.
const FILL = { height: "calc(100svh - 3rem)" };

/** The workflow editor: the bar, the canvas and the dock. */
export function WorkflowEditor() {
	const { project, workflow: name } = routeApi.useParams();
	const draftKey = buildDraftKey(project, name);
	const draft = useWorkflowDraft((state) => state.drafts[draftKey]);
	const stored = useQuery(
		storedWorkflowQueryOptions(
			project,
			name,
			draft !== undefined && draft.baseVersionId === undefined,
		),
	);
	const stepList = useQuery(stepListQueryOptions());
	const steps = stepList.data?.items;
	useEffect(() => {
		useEditorStore.getState().enter(draftKey);
	}, [draftKey]);
	const form = stored.data?.workflow;
	const versionId = stored.data?.version.version_id;
	useEffect(() => {
		if (form == null || versionId === undefined) return;
		const held = useWorkflowDraft.getState();
		const existing = held.drafts[draftKey];
		if (existing === undefined) held.open(draftKey, form, versionId);
		else if (existing.baseVersionId !== versionId) {
			// A draft built on an older version: drop it when it holds no edit, else ask.
			if (existing.edits === 0) held.reset(draftKey, form, versionId);
			else useEditorStore.setState({ conflict: true });
		}
	}, [draftKey, form, versionId]);

	// A workflow that was never saved has a draft and no stored version.
	const isNew = draft !== undefined && draft.baseVersionId === undefined;
	if (isApiNotFound(stored.error) && !isNew) throw notFound();
	const failed =
		(stored.error !== null && !isApiNotFound(stored.error)) ||
		(stored.data !== undefined && stored.data.workflow === null) ||
		stepList.error !== null;
	if (failed)
		return (
			<WorkflowEditorFailed
				detail={
					stored.data?.unreadable_reason ??
					problemOf(stored.error ?? stepList.error)?.detail ??
					undefined
				}
				onRetry={() => {
					void stored.refetch();
					void stepList.refetch();
				}}
			/>
		);
	if (draft === undefined || steps === undefined)
		return <WorkflowEditorSkeleton />;
	return (
		<LoadedEditor
			project={project}
			name={name}
			draftKey={draftKey}
			steps={steps}
		/>
	);
}

export function WorkflowEditorFailed({
	detail,
	onRetry,
}: {
	detail: string | undefined;
	onRetry: () => void;
}) {
	const { t } = useLingui();
	return (
		<div className="canvas-dots grid place-items-center" style={FILL}>
			<div
				role="alert"
				className="grid max-w-md gap-2 rounded-2xl border border-destructive/40 bg-card p-6 shadow-xs"
			>
				<b className="text-base">{t`The editor cannot open this workflow`}</b>
				<p className="text-sm text-foreground-secondary">
					{detail ??
						t`The server did not answer. Check that it is running, then try again.`}
				</p>
				<Button variant="outline" className="w-fit" onClick={onRetry}>
					{t`Try again`}
				</Button>
			</div>
		</div>
	);
}

export function WorkflowEditorSkeleton() {
	return (
		<div className="flex flex-col" style={FILL}>
			<div className="flex h-12 items-center gap-2 border-b bg-card px-3.5">
				<Skeleton className="h-4 w-32" />
				<Skeleton className="h-5 w-8" />
				<span className="grow" />
				<Skeleton className="h-7 w-48" />
				<Skeleton className="h-7 w-28" />
			</div>
			<div className="flex min-h-0 flex-1">
				<div className="canvas-dots grid flex-1 content-start gap-5 px-6 pt-5">
					<Skeleton className="h-8 w-80 rounded-xl" />
					<Skeleton className="h-8 w-56 rounded-2xl" />
					<Skeleton className="h-40 w-130 rounded-2xl" />
					<Skeleton className="h-8 w-72 rounded-2xl" />
				</div>
				<div className="grid w-100 shrink-0 content-start gap-3 border-s bg-card p-4">
					<Skeleton className="h-6 w-60" />
					<Skeleton className="h-32 w-full" />
				</div>
			</div>
		</div>
	);
}

function LoadedEditor({
	project,
	name,
	draftKey,
	steps: catalogue,
}: {
	project: string;
	name: string;
	draftKey: string;
	steps: NonNullable<EditorValue["steps"]>;
}) {
	const draft = useWorkflowDraft((state) => state.drafts[draftKey]);
	const stored = useQuery(
		storedWorkflowQueryOptions(
			project,
			name,
			draft?.baseVersionId === undefined,
		),
	).data;
	const networks = useQuery(getListNetworksQueryOptions(project)).data?.items;
	const viewing = useEditorStore((state) => state.viewing);
	const viewed = useQuery(
		workflowVersionQueryOptions(project, name, viewing?.versionId),
	).data?.workflow;
	const isReadOnly = viewing !== undefined && viewed != null;
	const form = (isReadOnly ? viewed : draft?.form) ?? {
		name,
		variables: [],
		steps: [],
	};
	const storedForm = stored?.workflow;
	const isDirty = useMemo(
		() =>
			storedForm == null || JSON.stringify(storedForm) !== JSON.stringify(form),
		[storedForm, form],
	);
	const { t } = useLingui();
	const functionGroup = t`This workflow`;
	const steps = useMemo(
		() => [...catalogue, ...describeFunctions(form, catalogue, functionGroup)],
		[catalogue, form, functionGroup],
	);
	const column = useMemo(() => buildColumn(form, steps), [form, steps]);
	const check = useWorkflowCheck(project, form);
	const shown = useShownRun(project, name, form);
	const actions = useRunActions({
		project,
		name,
		draftKey,
		stored,
		isDirty,
		refusal: check.refusal,
		liveRunId: shown.liveRun?.id,
	});
	const value: EditorValue = {
		project,
		name,
		draftKey,
		stored,
		form,
		isDirty: isDirty && !isReadOnly,
		isReadOnly,
		steps,
		column,
		check,
		shown,
		networks: (networks ?? []).map((network) => network.name),
		edit: (change, coalesce) => {
			if (!isReadOnly)
				useWorkflowDraft.getState().edit(draftKey, change, coalesce);
		},
		startRun: actions.start,
		cancelRun: actions.cancel,
		isStarting: actions.isStarting,
	};
	useUnfoldTo(
		draftKey,
		form,
		check.refusal?.step_id ??
			readRefusedFunctionStep(form, check.refusal?.location),
	);
	useFollowScroll(
		readFollowedStep(shown.nodes, shown.isLive),
		shown.liveRun?.id,
	);
	useEditorShortcuts({
		undo: () => {
			if (!isReadOnly) useWorkflowDraft.getState().undo(draftKey);
		},
		redo: () => {
			if (!isReadOnly) useWorkflowDraft.getState().redo(draftKey);
		},
		save: () => {
			if (!isReadOnly) actions.save();
		},
		run: () => {
			if (shown.liveRun === undefined && !isReadOnly) actions.start({});
		},
		runToSelected: () => {
			const { selectedId, selectedKey, passes } = useEditorStore.getState();
			const found =
				selectedId === undefined
					? undefined
					: findPassPlace(
							column,
							selectedId,
							shown.nodes,
							passes,
							undefined,
							selectedKey,
						);
			if (found !== undefined && shown.liveRun === undefined && !isReadOnly)
				actions.start({ upTo: found.key });
		},
		deselect: () => useEditorStore.getState().select(undefined),
	});
	return (
		<EditorContext value={value}>
			<div className="flex flex-col" style={FILL}>
				<EditorToolbar
					onSave={actions.save}
					isSaving={actions.isSaving}
					onCancel={actions.cancel}
					isCancelling={actions.isCancelling}
				/>
				<ConflictBand />
				{isReadOnly && viewing !== undefined && (
					<ReadOnlyBand number={viewing.number} />
				)}
				<div className="flex min-h-0 flex-1">
					<ScrollArea
						data-workflow-canvas
						data-read-only={isReadOnly || undefined}
						className="group/canvas canvas-dots min-h-0 min-w-0 flex-1"
					>
						<WorkflowCanvas />
					</ScrollArea>
					<EditorDock />
				</div>
			</div>
			<RunValuesDialog />
			<RunAnnouncer />
		</EditorContext>
	);
}

// A refusal of a function names no step: the function's first step stands for it.
function readRefusedFunctionStep(
	form: WorkflowForm,
	location: string | undefined,
): string | undefined {
	const at = /^functions\.(\d+)/.exec(location ?? "")?.[1];
	const step =
		at === undefined ? undefined : readFunctions(form)[Number(at)]?.steps[0];
	return step !== undefined && "id" in step ? step.id : undefined;
}

// The frames around a node, and, for a function's step, the call that shows it: the
// one its key names, else the first.
function listOpeners(form: WorkflowForm, id: string, key?: string): string[] {
	const owners = listOwners(form, id);
	const inFunction = owners.find((owner) => owner.startsWith(FUNCTION_OWNER));
	if (inFunction === undefined) return owners;
	const step = `${FUNCTION_STEP}${inFunction.slice(FUNCTION_OWNER.length)}`;
	const calls = listIds(form).filter((held) => {
		const node = findNode(form, held);
		return node?.kind === "step" && node.step === step;
	});
	const named = key?.split("/") ?? [];
	const call = calls.find((held) => named.includes(held)) ?? calls[0];
	return call === undefined
		? owners
		: [...owners, `call:${call}`, ...listOpeners(form, call, key)];
}

// A step that is selected, focused or refused inside a folded frame opens its frames.
function useUnfoldTo(
	draftKey: string,
	form: WorkflowForm,
	refusedId: string | undefined,
) {
	const selectedId = useEditorStore((state) => state.selectedId);
	const focusId = useEditorStore((state) => state.focusId);
	const selectedKey = useEditorStore((state) => state.selectedKey);
	const formRef = useRef(form);
	formRef.current = form;
	useEffect(() => {
		const owners = [selectedId, focusId, refusedId].flatMap((id) =>
			id === undefined ? [] : listOpeners(formRef.current, id, selectedKey),
		);
		// A frame opens by leaving the folded set; a call, the other way, by joining it.
		const calls = owners.filter((owner) => owner.startsWith("call:"));
		const frames = owners.filter((owner) => !owner.startsWith("call:"));
		if (frames.length > 0)
			useFolds.getState().setFolded(draftKey, frames, false);
		if (calls.length > 0) useFolds.getState().setFolded(draftKey, calls, true);
	}, [draftKey, selectedId, focusId, refusedId, selectedKey]);
}

function ReadOnlyBand({ number }: { number: number }) {
	const { t } = useLingui();
	return (
		<div
			role="status"
			className="flex shrink-0 items-center gap-3 border-b border-brand/30 bg-brand-soft px-3.5 py-2 text-sm"
		>
			<span className="font-medium">{t`Showing v${number}, read only`}</span>
			<span className="text-foreground-secondary">{t`The version an earlier run ran. Your draft is kept.`}</span>
			<span className="grow" />
			<Button
				size="sm"
				onClick={() => useEditorStore.setState({ viewing: undefined })}
			>
				{t`Back to the draft`}
			</Button>
		</div>
	);
}

function ConflictBand() {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const conflict = useEditorStore((state) => state.conflict);
	const key = useEditorStore((state) => state.key);
	if (!conflict || key === undefined) return null;
	const [project, ...rest] = key.split("/");
	const name = rest.join("/");
	const read = () =>
		queryClient.fetchQuery({
			...storedWorkflowQueryOptions(project ?? "", name),
			staleTime: 0,
		});
	const band = (children: ReactNode) => (
		<div
			role="alert"
			className="flex shrink-0 items-center gap-3 border-b border-warning/40 bg-warning/10 px-3.5 py-2 text-sm animate-in fade-in-0 slide-in-from-top-1"
		>
			{children}
		</div>
	);
	return band(
		<>
			<span className="font-medium">{t`This workflow changed since you opened it.`}</span>
			<span className="text-foreground-secondary">{t`Someone saved a newer version.`}</span>
			<span className="grow" />
			<Button
				size="sm"
				variant="outline"
				onClick={async () => {
					const latest = await read();
					const workflow = fromWireForm(latest.workflow);
					if (workflow != null)
						useWorkflowDraft
							.getState()
							.reset(key, workflow, latest.version.version_id);
					useEditorStore.setState({ conflict: false });
				}}
			>
				{t`Reload`}
			</Button>
			<Button
				size="sm"
				onClick={async () => {
					const latest = await read();
					useWorkflowDraft.getState().rebase(key, latest.version.version_id);
					useEditorStore.setState({ conflict: false });
				}}
			>
				{t`Keep my draft`}
			</Button>
		</>,
	);
}
