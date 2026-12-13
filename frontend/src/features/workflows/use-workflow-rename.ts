import { useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMatchRoute, useRouter } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowUpdate } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowUpdate";
import type { Workflow } from "@tz-ps-conductor/sdk/generated/model/workflow";
import {
	getListWorkflowRunsQueryKey,
	getListWorkflowsQueryKey,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowQueryKey,
	getListWorkflowVersionsQueryKey,
	getListWorkflowVersionsQueryOptions,
	saveWorkflow,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import type { RenameRefusal } from "@/features/forms/rename-dialog";
import type { RenameTarget } from "@/features/workflows/use-rename-workflow";
import {
	type DraftSlot,
	useWorkflowDrafts,
	type WorkflowDraft,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowFolds } from "@/features/workflows/use-workflow-folds";
import { olderRunsQueryKey } from "@/features/workflows/use-workflow-older-runs";
import { useWorkflowRunStarts } from "@/features/workflows/use-workflow-run-starts";
import { workflowRunsQueryOptions } from "@/features/workflows/use-workflow-runs";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import {
	inOrder,
	markShown,
	renameCachedRuns,
	storedWorkflowQueryOptions,
} from "@/features/workflows/utils";
import {
	announceWorkflowRenamed,
	type DraftMove,
	forgetFollowedRename,
	noteFollowedRename,
} from "@/features/workflows/workflow-renames";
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
	const matchRoute = useMatchRoute();
	const followRename = useFollowRename();
	const { project, name: from, isDraft } = target;
	const mutation = useMutation({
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
		replaces?: (held: WorkflowDraft) => boolean,
	) => {
		let moved: DraftMove;
		try {
			moved = await useWorkflowDrafts
				.getState()
				.moveWorkflow(project, from, to, slot, onto, replaces);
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

	const isShowing = () =>
		matchRoute({
			to: EDITOR,
			params: { project, workflow: from },
			pending: router.state.status === "pending" || undefined,
		}) !== false &&
		((router.latestLocation.search as { draft?: boolean }).draft === true) ===
			isDraft;

	const handOver = async (to: string, isLeft: boolean, moved: DraftMove) => {
		announceWorkflowRenamed({ project, from, to, isDraft, moved });
		useWorkflowFolds.getState().moveFolds(project, from, to);
		useWorkflowSaved.getState().forgetWorkflow(project, from);
		useWorkflowRunStarts.getState().forgetWorkflow(project, from);
		if (!isShowing()) {
			forgetFollowedRename({ project, from, to, isDraft });
			return;
		}
		noteFollowedRename({ project, from, to, isDraft });
		let isFollowing = false;
		const following = followRename(
			{ to: EDITOR, params: { project, workflow: from } },
			{ to: EDITOR, params: { project, workflow: to } },
			() => {
				isFollowing = true;
				markShown({
					project,
					workflow: to,
					draft: isDraft,
					cause: "stay",
				});
			},
			// Changes the browser would not move stay under the old name, so leaving asks.
			!isLeft,
		);
		if (!isFollowing) forgetFollowedRename({ project, from, to, isDraft });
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
		if (moved === "kept")
			return t`${to} already holds unsaved changes in another window.`;
		if (moved === "refused")
			return { aboveField: t`Could not rename the workflow. Try again.` };
		if (moved === "none") return undefined;
		toast.add({ title: t`Workflow renamed`, type: "success" });
		await handOver(to, false, moved);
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
			if (refusal?.type === "/problems/workflow-run-in-progress")
				return t`A run of this workflow is in progress. Wait for it to end, or cancel it, and rename again.`;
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
		// Noted before the runs take the new name: the drafts' lock can let the editor draw
		// them under the old one, which would take them for another workflow's.
		if (isShowing())
			noteFollowedRename({ project, from, to: renamed.name, isDraft });
		const runKeys = renameCachedRuns(queryClient, project, from, renamed.name);
		const versions = await queryClient
			.fetchQuery({
				...getListWorkflowVersionsQueryOptions(project, renamed.name),
				staleTime: 0,
				retry: false,
			})
			.catch(() => undefined);
		const own = new Set([
			head.version.version_id,
			renamed.version.version_id,
			...(versions?.items ?? []).map((each) => each.version_id),
		]);
		const moved = await moveDraft(
			renamed.name,
			"stored",
			{ from: head.version.version_id, to: renamed.version.version_id },
			// A `stored` slot under the new name on a version of this workflow holds edits
			// another window made since the server stored it there. One on no version of it is
			// a leftover no stored workflow owns, and would show as this one's edits. Without
			// the version list, a slot on an older version of this one would look like that.
			(held) =>
				held.baseVersionId === undefined ||
				(versions !== undefined && !own.has(held.baseVersionId)),
		);
		await handOver(renamed.name, moved !== "moved" && moved !== "none", moved);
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

	// The whole rename, hand-over included, is the keyed mutation, so a save or a run
	// waits until the editor has left the old name, which then answers 404.
	const renaming = useMutation({
		mutationKey: renameMutationKey(project, from),
		mutationFn: (to: string) => (isDraft ? renameDraft(to) : renameStored(to)),
	});

	return (to: string) => renaming.mutateAsync(to);
}
