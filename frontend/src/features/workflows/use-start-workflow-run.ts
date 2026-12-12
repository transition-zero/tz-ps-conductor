import { useLingui } from "@lingui/react/macro";
import {
	useIsMutating,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { getRouteApi, useMatchRoute, useRouter } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunCreate } from "@tz-ps-conductor/sdk/generated/model/workflowRunCreate";
import {
	createWorkflowRun,
	getCreateWorkflowRunMutationKey,
	getGetWorkflowRunGraphQueryOptions,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useCallback } from "react";
import { hasDefault } from "@/features/workflows/form";
import { useEditedSlot } from "@/features/workflows/use-edited-slot";
import { useRaiseNewerVersion } from "@/features/workflows/use-raise-newer-version";
import {
	saveMutationKey,
	useSaveWorkflow,
} from "@/features/workflows/use-save-workflow";
import { useShownWorkflow } from "@/features/workflows/use-shown-workflow";
import {
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { renameMutationKey } from "@/features/workflows/use-workflow-rename";
import { useWorkflowRunContext } from "@/features/workflows/use-workflow-run-context";
import {
	type RunRequest,
	useWorkflowRunStarts,
} from "@/features/workflows/use-workflow-run-starts";
import { readRunsAfterStart } from "@/features/workflows/use-workflow-runs";
import {
	newerOf,
	useWorkflowSaved,
} from "@/features/workflows/use-workflow-saved";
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

// The save before a start said why it was refused, so the start says nothing more, but
// for a stale one, whose newer-version banner a run view does not show.
class SaveRefused extends Error {
	constructor(readonly isStale: boolean) {
		super("The draft was not saved.");
	}
}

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
 * them first through the values dialog. A start from a viewed run goes back to editing
 * once it is answered, while that run is still shown, so the new run shows on the canvas.
 */
export function useStartWorkflowRun(): {
	start: (request: RunRequest) => void;
	isStarting: boolean;
	isBusy: boolean;
	savesFirst: boolean;
} {
	const { t } = useLingui();
	const { project, workflow } = routeApi.useParams();
	const opens = routeApi.useRouteContext({
		select: (context) => context.opens,
	});
	const queryClient = useQueryClient();
	const navigate = routeApi.useNavigate();
	const matchRoute = useMatchRoute();
	const router = useRouter();
	const viewedRunId = routeApi.useSearch({ select: (search) => search.run });
	// The draft's form, also while a run's or an earlier version's is shown.
	const form =
		useShownWorkflow(project, workflow, useEditedSlot(project, workflow, opens))
			?.form ?? null;
	const { saveAsync } = useSaveWorkflow();
	const raiseNewer = useRaiseNewerVersion(project, workflow);
	const mutationKey = startRunMutationKey(project, workflow);
	const isStarting = useIsMutating({ mutationKey }) > 0;
	const isSaving =
		useIsMutating({ mutationKey: saveMutationKey(project, workflow) }) > 0;
	const isRenaming =
		useIsMutating({ mutationKey: renameMutationKey(project, workflow) }) > 0;
	// In a run view, which run is live is unknown until the list is read, and a start is refused over one.
	const {
		runs,
		isListPending: listPending,
		isListError,
	} = useWorkflowRunContext();
	const isListPending =
		viewedRunId !== undefined &&
		runs === undefined &&
		(listPending || isListError);
	const edits = useWorkflowDrafts(
		(state) => workflowDraftOf(state.drafts, project, workflow, opens)?.edits,
	);
	const isSavedFirst = savesFirst(opens, edits);
	// Whether the editor still shows `viewedRun`, or editing when it is undefined, counting
	// a navigation in flight as already landed. An earlier version is not editing.
	const isShowing = (viewedRun: string | undefined) =>
		matchRoute({
			to: "/projects/$project/workflows/$workflow",
			params: { project, workflow },
			pending: router.state.status === "pending" || undefined,
		}) !== false &&
		router.latestLocation.search.run === viewedRun &&
		(viewedRun !== undefined ||
			router.latestLocation.search.version === undefined);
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
		mutationFn: async ({
			viewedRun: _,
			...request
		}: RunRequest & {
			viewedRun: string | undefined;
		}): Promise<WorkflowRun> => {
			const draft = workflowDraftOf(
				useWorkflowDrafts.getState().drafts,
				project,
				workflow,
				opens,
			);
			const isSaved = savesFirst(opens, draft?.edits);
			const newer = () =>
				newerOf(useWorkflowSaved.getState().newer, project, workflow);
			const before = newer();
			const version = isSaved
				? await saveAsync()
				: queryClient.getQueryData<StoredWorkflow>(
						storedWorkflowQueryOptions(project, workflow).queryKey,
					);
			if (version === undefined) {
				const after = newer();
				throw new SaveRefused(after !== undefined && after !== before);
			}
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
			try {
				const run = await createWorkflowRun(project, version.name, body, {
					headers: { "If-Match": `"${versionId}"`, "Idempotency-Key": key },
				});
				starts.retire(sent);
				return run;
			} catch (error) {
				if (error instanceof ApiError && error.status < 500)
					starts.retire(sent);
				else starts.keep(sent, key);
				throw new StartRefused(error, isSaved);
			}
		},
		onSuccess: (run, { viewedRun }) => {
			useWorkflowRunStarts.getState().closeAsking(project, workflow);
			if (viewedRun !== undefined && isShowing(viewedRun))
				void navigate({ search: (prev) => ({ ...prev, run: undefined }) });
			void readRunsAfterStart(queryClient, project, workflow, run);
		},
		onError: async (error, { viewedRun, ...request }) => {
			const leavesView = viewedRun !== undefined;
			const sayStale = () =>
				toast.add({
					title: t`Could not start the run`,
					description: t`This workflow changed since you opened it. Go back to editing to choose what to do with your changes.`,
					type: "error",
				});
			if (error instanceof SaveRefused && error.isStale && leavesView)
				sayStale();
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
				void readRunsAfterStart(queryClient, project, workflow);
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
				// The dialog starts a Run from at the earlier run's values; unread, at the defaults.
				if (request.from !== undefined)
					await queryClient
						.fetchQuery({
							...getGetWorkflowRunGraphQueryOptions(request.from.runId),
							staleTime: "static",
						})
						.catch(() => undefined);
				// The dialog would ask over a run other than the one it starts from.
				if (!isShowing(viewedRun)) {
					useWorkflowRunStarts.getState().closeAsking(project, workflow);
					refuse(
						typeof problem.detail === "string" ? problem.detail : t`Try again.`,
						isSaved,
						true,
					);
					return;
				}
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
				const isRaised = await raiseNewer(base?.baseVersionId);
				// The banner offers what to do with edits; with none, the editor shows the newer version.
				if (isRaised && (base?.edits ?? 0) > 0) {
					if (leavesView) sayStale();
					return;
				}
			}
			// A server error or no answer may have come after the server recorded the run.
			const isAnswered = isClientError(cause);
			if (!isAnswered) void readRunsAfterStart(queryClient, project, workflow);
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
				}) > 0 ||
				queryClient.isMutating({
					mutationKey: renameMutationKey(project, workflow),
				}) > 0 ||
				isListPending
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
			mutate({ ...request, viewedRun: viewedRunId });
		},
		[form, project, workflow, mutate, queryClient, viewedRunId, isListPending],
	);
	return {
		start,
		isStarting,
		isBusy: isStarting || isSaving || isRenaming || isListPending,
		savesFirst: isSavedFirst,
	};
}
