import { useLingui } from "@lingui/react/macro";
import {
	useIsMutating,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunCreate } from "@tz-ps-conductor/sdk/generated/model/workflowRunCreate";
import type { WorkflowRunPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunPage";
import {
	createWorkflowRun,
	getCreateWorkflowRunMutationKey,
	getListWorkflowRunsQueryKey,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useCallback } from "react";
import { WORKFLOW_RUNS_LISTED } from "@/features/workflows/constants";
import { hasDefault } from "@/features/workflows/form";
import { useRaiseNewerVersion } from "@/features/workflows/use-raise-newer-version";
import {
	saveMutationKey,
	useSaveWorkflow,
} from "@/features/workflows/use-save-workflow";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import {
	type RunRequest,
	useWorkflowRunStarts,
} from "@/features/workflows/use-workflow-run-starts";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import { isClientError, problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

export const startRunMutationKey = (project: string, name: string) => [
	...getCreateWorkflowRunMutationKey(),
	project,
	name,
];

const IN_PROGRESS = "/problems/workflow-run-in-progress";
const STALE = "/problems/precondition-failed";
const INVALID_VALUES = "/problems/invalid-workflow-values";
const VALUE_LOCATION = "body.values.";

// The save before a start said why it was refused, so the start says nothing more.
class SaveRefused extends Error {}

class StartRefused extends Error {
	constructor(
		readonly cause: unknown,
		readonly isSaved: boolean,
	) {
		super("The run was not started.");
	}
}

/** Whether a start saves the draft first: one never saved, or one holding edits. */
export const savesFirst = (
	opens: "draft" | "stored",
	edits: number | undefined,
) => opens === "draft" || (edits ?? 0) > 0;

/**
 * The one place a run of the editor's workflow starts. It saves the draft first when it
 * holds edits or was never saved, then starts the run under `If-Match` of that version,
 * and tells a refusal apart by its problem `type`. A start that needs inputs asks for
 * them first through the values dialog.
 */
export function useStartWorkflowRun(): {
	start: (request: RunRequest) => void;
	isStarting: boolean;
	savesFirst: boolean;
} {
	const { t } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const opens = routeApi.useRouteContext({
		select: (context) => context.opens,
	});
	const queryClient = useQueryClient();
	const { form, refetch } = useWorkflowRunContext();
	const { saveAsync } = useSaveWorkflow();
	const raiseNewer = useRaiseNewerVersion(project, workflow);
	const mutationKey = startRunMutationKey(project, workflow);
	const isStarting = useIsMutating({ mutationKey }) > 0;
	const edits = useWorkflowDrafts(
		(state) => workflowDraftOf(state.drafts, project, workflow, opens)?.edits,
	);
	const isSavedFirst = savesFirst(opens, edits);
	const refuse = (description: string, isSaved: boolean, isAnswered: boolean) =>
		toast.add({
			title: t`Could not start the run`,
			description: !isSaved
				? description
				: isAnswered
					? t`The version was saved, but the run was not started. ${description}`
					: t`The version was saved, but the run may not have started. ${description}`,
			type: "error",
		});
	const mutation = useMutation({
		mutationKey,
		mutationFn: async (request: RunRequest): Promise<WorkflowRun> => {
			const draft = workflowDraftOf(
				useWorkflowDrafts.getState().drafts,
				project,
				workflow,
				opens,
			);
			const isSaved = savesFirst(opens, draft?.edits);
			const version = isSaved
				? await saveAsync()
				: queryClient.getQueryData<StoredWorkflow>(
						storedWorkflowQueryOptions(project, workflow).queryKey,
					);
			if (version === undefined) throw new SaveRefused();
			const body: WorkflowRunCreate = {
				...(request.values !== undefined && { values: request.values }),
				...(request.upTo !== undefined && { up_to: request.upTo }),
				...(request.from !== undefined && {
					from_run_id: request.from.runId,
					from_step_key: request.from.stepKey,
				}),
			};
			const versionId = version.version.version_id;
			const sent = JSON.stringify([project, version.name, versionId, body]);
			const starts = useWorkflowRunStarts.getState();
			const key = starts.keyFor(sent);
			starts.keep(sent, key);
			try {
				const run = await createWorkflowRun(project, version.name, body, {
					headers: { "If-Match": `"${versionId}"`, "Idempotency-Key": key },
				});
				starts.retire(sent);
				return run;
			} catch (error) {
				if (error instanceof ApiError && error.status < 500)
					starts.retire(sent);
				throw new StartRefused(error, isSaved);
			}
		},
		onSuccess: (run) => {
			useWorkflowRunStarts.getState().closeAsking(project, workflow);
			const { queryKey } = workflowRunsQueryOptions(project, workflow);
			// Seeded, the list's first read, if still in flight, is cancelled by the
			// invalidation below rather than joined: it may predate the run.
			queryClient.setQueryData<WorkflowRunPage>(queryKey, (held) =>
				held === undefined
					? { items: [run], total: 1, limit: WORKFLOW_RUNS_LISTED, offset: 0 }
					: held.items.some((each) => each.id === run.id)
						? held
						: { ...held, items: [run, ...held.items], total: held.total + 1 },
			);
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowRunsQueryKey(project),
			});
		},
		onError: async (error, request) => {
			if (!(error instanceof StartRefused)) return;
			const { cause, isSaved } = error;
			const problem = problemOf(cause);
			if (problem?.type !== INVALID_VALUES)
				useWorkflowRunStarts.getState().closeAsking(project, workflow);
			if (problem?.type === IN_PROGRESS) {
				toast.add({
					title: t`A run of this workflow is in progress`,
					description: t`Wait for it to end, or cancel it, and run again.`,
					type: "error",
				});
				void refetch();
				return;
			}
			if (problem?.type === INVALID_VALUES) {
				const errors = Object.fromEntries(
					(problem.errors ?? []).flatMap(({ location, message }) =>
						location.startsWith(VALUE_LOCATION)
							? [[location.slice(VALUE_LOCATION.length), message]]
							: [],
					),
				);
				const isOnField = (form?.variables ?? []).some((variable) =>
					Object.hasOwn(errors, variable.name),
				);
				useWorkflowRunStarts
					.getState()
					.ask(
						project,
						workflow,
						{ ...request, askValues: true },
						errors,
						isOnField || typeof problem.detail !== "string"
							? undefined
							: problem.detail,
					);
				return;
			}
			if (problem?.type === STALE) {
				const base = workflowDraftOf(
					useWorkflowDrafts.getState().drafts,
					project,
					workflow,
					"stored",
				);
				await raiseNewer(base?.baseVersionId);
				// The banner offers what to do with edits; with none, the editor shows the newer version.
				if ((base?.edits ?? 0) > 0) return;
			}
			// A server error or no answer may have come after the server recorded the run.
			const isAnswered = isClientError(cause);
			if (!isAnswered) void refetch();
			refuse(
				typeof problem?.detail === "string"
					? problem.detail
					: isAnswered
						? t`Try again.`
						: t`The server did not answer. Try again.`,
				isSaved,
				isAnswered,
			);
		},
	});
	const { mutate } = mutation;
	const start = useCallback(
		(request: RunRequest) => {
			// A start while a save or start is in flight would send a second save on the old version.
			if (
				queryClient.isMutating({
					mutationKey: saveMutationKey(project, workflow),
				}) > 0 ||
				queryClient.isMutating({
					mutationKey: startRunMutationKey(project, workflow),
				}) > 0
			)
				return;
			const missing =
				request.from === undefined &&
				request.values === undefined &&
				(form?.variables ?? []).some((variable) => !hasDefault(variable));
			if (request.askValues === true || missing) {
				useWorkflowRunStarts
					.getState()
					.ask(project, workflow, { ...request, askValues: true });
				return;
			}
			mutate(request);
		},
		[form, project, workflow, mutate, queryClient],
	);
	return { start, isStarting, savesFirst: isSavedFirst };
}
