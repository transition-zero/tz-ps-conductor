import { useLingui } from "@lingui/react/macro";
import {
	type QueryClient,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowUpdate } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowUpdate";
import type { Workflow } from "@tz-ps-conductor/sdk/generated/model/workflow";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunPage } from "@tz-ps-conductor/sdk/generated/model/workflowRunPage";
import {
	getGetWorkflowRunQueryKey,
	getListWorkflowRunsQueryKey,
	getListWorkflowsQueryKey,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowQueryKey,
	getListWorkflowVersionsQueryKey,
	saveWorkflow,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import type { RenameRefusal } from "@/features/forms/rename-dialog";
import type { RenameTarget } from "@/features/workflows/use-rename-workflow";
import {
	type DraftSlot,
	useWorkflowDrafts,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
import { olderRunsQueryKey } from "@/features/workflows/use-workflow-older-runs";
import { useWorkflowRunStarts } from "@/features/workflows/use-workflow-run-starts";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import {
	inOrder,
	markShown,
	storedWorkflowQueryOptions,
} from "@/features/workflows/utils";
import { announceWorkflowRenamed } from "@/features/workflows/workflow-renames";
import { problemOf } from "@/lib/errors";
import { useFollowRename } from "@/lib/follow-rename";
import { removePath, updateListItems } from "@/lib/query-client";
import { toast } from "@/ui/toast";

export const renameMutationKey = (project: string, name: string) =>
	["workflow-rename", project, name] as const;

const EDITOR = "/projects/$project/workflows/$workflow" as const;

const NAME_REFUSALS: ReadonlySet<string> = new Set([
	"/problems/workflow-exists",
	"/problems/invalid-workflow",
	"/problems/validation-failed",
]);

// The cached runs of `from` read as `to`'s, so a run view or the live run on the bar
// does not take them for another workflow's until they are read again.
export function renameCachedRuns(
	queryClient: QueryClient,
	project: string,
	from: string,
	to: string,
) {
	const renamed = (run: WorkflowRun) =>
		run.project === project && run.name === from ? { ...run, name: to } : run;
	const page = queryClient.getQueryData<WorkflowRunPage>(
		workflowRunsQueryOptions(project, from).queryKey,
	);
	if (page !== undefined)
		queryClient.setQueryData<WorkflowRunPage>(
			workflowRunsQueryOptions(project, to).queryKey,
			{ ...page, items: page.items.map(renamed) },
		);
	return queryClient
		.getQueryCache()
		.findAll({
			predicate: ({ queryKey, state }) => {
				const held = state.data as WorkflowRun | undefined;
				return (
					queryKey.length === 1 &&
					queryKey[0] === getGetWorkflowRunQueryKey(held?.id ?? "")[0] &&
					held?.project === project &&
					held.name === from
				);
			},
		})
		.map(({ queryKey, state }) => {
			queryClient.setQueryData(queryKey, renamed(state.data as WorkflowRun));
			return queryKey;
		});
}

/**
 * Renames a workflow: a stored one by saving the version the editor holds under the new
 * name, an unsaved draft in this browser alone. Each piece of state kept under the name,
 * the draft, the folds, the caches and the URL, then follows it. Resolves the refusal to
 * show, or undefined once renamed.
 */
export function useWorkflowRename(target: RenameTarget) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const router = useRouter();
	const followRename = useFollowRename();
	const { project, name: from, isDraft } = target;
	const mutation = useMutation({
		mutationKey: renameMutationKey(project, from),
		mutationFn: ({
			data,
			ifMatch,
		}: {
			data: StoredWorkflowUpdate;
			ifMatch: string;
		}) =>
			inOrder(() =>
				saveWorkflow(project, from, data, {
					headers: { "If-Match": `"${ifMatch}"` },
				}),
			),
	});

	const moveDraft = async (
		to: string,
		slot: DraftSlot,
		onto?: { from: string; to: string },
	) => {
		let moved: "moved" | "kept" | "none" | "refused";
		try {
			moved = await useWorkflowDrafts.getState().moveWorkflow(
				project,
				from,
				to,
				slot,
				onto,
				// The server has just stored the workflow under `to`, so a `stored` slot there
				// is a leftover no stored workflow owns, and would show as this one's edits.
				slot === "stored",
			);
		} catch {
			moved = "refused";
		}
		if (moved === "refused")
			toast.add({
				title: t`This browser would not move your changes to ${to}.`,
				description: t`They stay in this browser under the old name, ${from}.`,
				type: "warning",
			});
		return moved;
	};

	const handOver = async (to: string, isLeft: boolean) => {
		announceWorkflowRenamed({ project, from, to, isDraft });
		useWorkflowFolds.getState().moveFolds(project, from, to);
		useWorkflowSaved.getState().forgetWorkflow(project, from);
		useWorkflowRunStarts.getState().forgetWorkflow(project, from);
		const isShowing =
			((router.state.location.search as { draft?: boolean }).draft === true) ===
			isDraft;
		if (!isShowing) return;
		const following = followRename(
			{ to: EDITOR, params: { project, workflow: from } },
			{ to: EDITOR, params: { project, workflow: to } },
			() =>
				markShown({
					project,
					workflow: to,
					draft: isDraft,
					cause: "stay",
				}),
			// Changes the browser would not move stay under the old name, so leaving asks.
			!isLeft,
		);
		// Leaving then waits on the person's answer, which the rename does not.
		if (!isLeft) await following;
	};

	const readHead = async () => {
		const options = storedWorkflowQueryOptions(project, from);
		return (
			queryClient.getQueryData<StoredWorkflow>(options.queryKey) ??
			(await queryClient.fetchQuery({ ...options, staleTime: "static" }))
		);
	};

	const readNewer = async () => {
		const options = storedWorkflowQueryOptions(project, from);
		await queryClient.cancelQueries({
			queryKey: options.queryKey,
			exact: true,
		});
		await queryClient
			.fetchQuery({ ...options, staleTime: 0 })
			.catch(() => undefined);
	};

	const renameDraft = async (to: string): Promise<RenameRefusal> => {
		const moved = await moveDraft(to, "draft");
		if (moved === "kept" || moved === "refused")
			return { aboveField: t`Could not rename the workflow. Try again.` };
		if (moved === "none") return undefined;
		toast.add({ title: t`Workflow renamed`, type: "success" });
		await handOver(to, false);
		return undefined;
	};

	const renameStored = async (to: string): Promise<RenameRefusal> => {
		let head: StoredWorkflow;
		try {
			head = await readHead();
		} catch (error) {
			return {
				aboveField:
					problemOf(error)?.detail ??
					t`Could not rename the workflow. Try again.`,
			};
		}
		if (head.workflow === null)
			return {
				aboveField:
					head.unreadable_reason ?? t`This workflow cannot be shown as steps.`,
			};
		let renamed: StoredWorkflow;
		try {
			renamed = await mutation.mutateAsync({
				ifMatch: head.version.version_id,
				data: {
					title: head.version.title,
					description: head.version.description ?? "",
					workflow: { ...head.workflow, name: to },
				},
			});
		} catch (error) {
			const refusal = problemOf(error);
			if (
				(error instanceof ApiError && error.status === 412) ||
				refusal?.type === "/problems/precondition-failed"
			) {
				await readNewer();
				return {
					aboveField: t`Someone saved a newer version since you opened this. Rename again to rename it.`,
				};
			}
			if (
				refusal?.detail !== undefined &&
				refusal.type !== undefined &&
				NAME_REFUSALS.has(refusal.type)
			)
				return refusal.detail;
			return {
				aboveField:
					refusal?.detail ?? t`Could not rename the workflow. Try again.`,
			};
		}
		toast.add({ title: t`Workflow renamed`, type: "success" });
		queryClient.setQueryData(
			storedWorkflowQueryOptions(project, renamed.name).queryKey,
			renamed,
		);
		queryClient.setQueryData(
			getGetWorkflowQueryKey(project, renamed.name, {
				version: renamed.version.version_id,
			}),
			renamed,
		);
		const listPath = getListWorkflowsQueryKey(project)[0];
		await queryClient.cancelQueries({ queryKey: [listPath] });
		updateListItems<Workflow>(queryClient, listPath, (item) =>
			item.name === from
				? { ...item, name: renamed.name, version: renamed.version }
				: item,
		);
		const runKeys = renameCachedRuns(queryClient, project, from, renamed.name);
		const moved = await moveDraft(renamed.name, "stored", {
			from: head.version.version_id,
			to: renamed.version.version_id,
		});
		await handOver(renamed.name, moved !== "moved" && moved !== "none");
		removePath(queryClient, getGetWorkflowQueryKey(project, from)[0]);
		queryClient.removeQueries({
			queryKey: workflowRunsQueryOptions(project, from).queryKey,
			exact: true,
		});
		queryClient.removeQueries({
			queryKey: olderRunsQueryKey(project, from),
			exact: true,
		});
		for (const queryKey of [
			getListWorkflowsQueryKey(project),
			getListWorkflowRunsQueryKey(project),
			getListWorkflowVersionsQueryKey(project, renamed.name),
			...runKeys,
		])
			void queryClient.invalidateQueries({ queryKey });
		return undefined;
	};

	return (to: string) => (isDraft ? renameDraft(to) : renameStored(to));
}
