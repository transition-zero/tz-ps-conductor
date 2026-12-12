import { useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowQueryKey,
	getGetWorkflowQueryOptions,
	getListWorkflowVersionsQueryKey,
	restoreWorkflowVersion,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useState } from "react";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

/**
 * Writes an earlier version's code as the workflow's newest version, on top of the
 * version the cache holds, then drops the edits to the stored workflow and edits the
 * restored one. Resolves undefined when nothing was written, with `problem` saying why.
 */
export function useRestoreWorkflow(project: string, name: string) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [problem, setProblem] = useState<string>();
	const mutation = useMutation({
		mutationFn: ({
			versionId,
			ifMatch,
		}: {
			versionId: string;
			ifMatch: string;
		}) =>
			restoreWorkflowVersion(
				project,
				name,
				versionId,
				{},
				{ headers: { "If-Match": `"${ifMatch}"` } },
			),
	});
	const restore = async (
		versionId: string,
	): Promise<StoredWorkflow | undefined> => {
		const current = queryClient.getQueryData<StoredWorkflow>(
			getGetWorkflowQueryKey(project, name),
		);
		if (current === undefined) return undefined;
		const from = queryClient.getQueryData<StoredWorkflow>(
			getGetWorkflowQueryKey(project, name, { version: versionId }),
		)?.version.version_number;
		setProblem(undefined);
		let restored: StoredWorkflow;
		try {
			restored = await mutation.mutateAsync({
				versionId,
				ifMatch: current.version.version_id,
			});
		} catch (error) {
			const refusal = problemOf(error);
			const isStale =
				(error instanceof ApiError && error.status === 412) ||
				refusal?.type === "/problems/precondition-failed";
			if (!isStale) {
				setProblem(
					refusal?.detail ?? t`Could not restore the version. Try again.`,
				);
				return undefined;
			}
			// The editor reads the workflow as static, which an invalidation does not read again.
			await Promise.allSettled([
				queryClient.fetchQuery({
					...getGetWorkflowQueryOptions(project, name),
					staleTime: 0,
				}),
				queryClient.invalidateQueries({
					queryKey: getListWorkflowVersionsQueryKey(project, name),
				}),
			]);
			setProblem(
				t`Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.`,
			);
			return undefined;
		}
		queryClient.setQueryData(getGetWorkflowQueryKey(project, name), restored);
		void queryClient.invalidateQueries({
			queryKey: getListWorkflowVersionsQueryKey(project, name),
		});
		void queryClient.invalidateQueries({
			queryKey: getListWorkflowsQueryKey(project),
		});
		try {
			await useWorkflowDrafts.getState().discard(project, name, "stored");
		} catch {
			toast.add({
				title: t`Could not discard the workflow in this browser.`,
				type: "error",
			});
		}
		useWorkflowSaved
			.getState()
			.setNumber(project, name, restored.version.version_number);
		void navigate({
			from: "/projects/$project/workflows/$workflow",
			to: "/projects/$project/workflows/$workflow",
			params: { project, workflow: name },
			search: (prev) => ({ ...prev, version: undefined }),
			replace: true,
		});
		const number = i18n.number(restored.version.version_number);
		toast.add({
			title: t`Saved v${number}`,
			description:
				from === undefined
					? undefined
					: t`${name} is back to how version ${i18n.number(from)} was.`,
			type: "success",
		});
		return restored;
	};
	return { restore, problem, isRestoring: mutation.isPending };
}
