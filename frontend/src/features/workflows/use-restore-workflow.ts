import { useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMatchRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowQueryKey,
	getListWorkflowVersionsQueryKey,
	restoreWorkflowVersion,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useRef, useState } from "react";
import {
	slotAsFound,
	useWorkflowDrafts,
	workflowDraftOf,
} from "@/features/workflows/use-workflow-drafts";
import { useWorkflowSaved } from "@/features/workflows/use-workflow-saved";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import { problemOf } from "@/lib/errors";
import { toast } from "@/ui/toast";

export interface RestoreProblem {
	text: string;
	// Set when the newer version a stale restore names could not be read.
	readAgain?: () => void;
}

/**
 * Writes an earlier version's code as the workflow's newest version, on top of the
 * version the cache holds, then drops the edits to the stored workflow as they stood
 * when the user confirmed, and edits the restored one. Resolves undefined when nothing
 * was written, with `problem` saying why. Busy until all of that is done.
 */
export function useRestoreWorkflow(project: string, name: string) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const router = useRouter();
	const matchRoute = useMatchRoute();
	const navigate = useNavigate();
	const [problem, setProblem] = useState<RestoreProblem>();
	const [isRestoring, setIsRestoring] = useState(false);
	// A second click lands before the re-render that disables the button.
	const running = useRef(false);
	const workflowKey = getGetWorkflowQueryKey(project, name);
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
		onSuccess: async (restored) => {
			// A read started before the restore could land after it and show the older version.
			await queryClient.cancelQueries({ queryKey: workflowKey, exact: true });
			// Another window may have saved on top of it, and History read that already.
			queryClient.setQueryData<StoredWorkflow>(workflowKey, (held) =>
				held !== undefined &&
				held.version.version_number > restored.version.version_number
					? held
					: restored,
			);
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowVersionsQueryKey(project, name),
			});
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowsQueryKey(project),
			});
		},
	});
	const busy = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
		if (running.current) return undefined;
		running.current = true;
		setIsRestoring(true);
		try {
			return await work();
		} finally {
			running.current = false;
			setIsRestoring(false);
		}
	};
	const readNewer = async () => {
		void queryClient.invalidateQueries({
			queryKey: getListWorkflowVersionsQueryKey(project, name),
		});
		try {
			// A read under way may have started before the write that made this one stale.
			await queryClient.cancelQueries({ queryKey: workflowKey, exact: true });
			// The editor reads the workflow as static, which an invalidation does not read again.
			await queryClient.fetchQuery({
				...storedWorkflowQueryOptions(project, name),
				staleTime: 0,
			});
			setProblem({
				text: t`Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.`,
			});
		} catch {
			setProblem({
				text: t`Someone saved a newer version since you opened this, and it could not be read.`,
				readAgain: () => void busy(readNewer),
			});
		}
	};
	const restore = (versionId: string) =>
		busy(async (): Promise<StoredWorkflow | undefined> => {
			const current = queryClient.getQueryData<StoredWorkflow>(workflowKey);
			if (current === undefined) return undefined;
			const from = queryClient.getQueryData<StoredWorkflow>(
				getGetWorkflowQueryKey(project, name, { version: versionId }),
			)?.version.version_number;
			// Taken before the flush waits on the lock, so an edit or a move made meanwhile is kept.
			const origin = router.history.location;
			const confirmed = slotAsFound(
				useWorkflowDrafts.getState().drafts,
				project,
				name,
				"stored",
			);
			if (!(await useWorkflowDrafts.getState().flush())) {
				setProblem({
					text: t`Your changes could not be stored in this browser, so nothing was restored. Try again.`,
				});
				return undefined;
			}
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
				if (isStale) await readNewer();
				else
					setProblem({
						text:
							refusal?.detail ?? t`Could not restore the version. Try again.`,
					});
				return undefined;
			}
			try {
				const isDiscarded = await useWorkflowDrafts
					.getState()
					.discard(project, name, "stored", confirmed);
				const isKept =
					workflowDraftOf(
						useWorkflowDrafts.getState().drafts,
						project,
						name,
						"stored",
					) !== undefined;
				if (!isDiscarded && isKept)
					toast.add({
						title: t`Your later changes were kept in this browser.`,
						type: "info",
					});
			} catch {
				toast.add({
					title: t`Could not discard the workflow in this browser.`,
					type: "error",
				});
			}
			const to = "/projects/$project/workflows/$workflow";
			const params = { project, workflow: name };
			const isHeld =
				queryClient.getQueryData<StoredWorkflow>(workflowKey)?.version
					.version_id === restored.version.version_id;
			if (isHeld && matchRoute({ to, params }))
				useWorkflowSaved
					.getState()
					.setNumber(project, name, restored.version.version_number);
			const here = router.history.location;
			if (
				here.href === origin.href &&
				here.state.__TSR_key === origin.state.__TSR_key
			)
				void navigate({
					from: to,
					to,
					params,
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
		});
	return {
		restore,
		problem,
		clearProblem: () => setProblem(undefined),
		isRestoring,
	};
}
