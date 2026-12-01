import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetRunQueryKey,
	getListRunsQueryKey,
	useCancelRun,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect, useRef } from "react";
import { holdHandover, writesNetwork } from "@/features/drafts/draft-lock";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { track } from "@/features/product-tips/track";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { useCancelSolve } from "@/features/runs/use-cancel-solve";
import { useOpenSolveAction } from "@/features/runs/use-open-solve-action";
import {
	claimAnnouncement,
	isInFlight,
	recentRunsQueryOptions,
	runQueryOptions,
	solveToastId,
} from "@/features/runs/utils";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { toast } from "@/ui/toast";

export function CancelSolve() {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const keep = useRef<HTMLButtonElement>(null);
	const target = useCancelSolve((state) => state.target);
	const close = useCancelSolve((state) => state.close);
	const openSolve = useOpenSolveAction();
	const project = target?.project ?? "";
	const name = target?.name ?? "";
	// Read afresh on open, since only an answer read after it can show the run settled.
	const recent = useQuery({
		...recentRunsQueryOptions(project, name),
		enabled: target !== null,
		staleTime: 0,
	});
	const listed = recent.data?.items.find((each) => each.id === target?.runId);
	// A run the recent runs do not list is read by its id, as is any run once they
	// cannot be read: a failed refetch keeps their last, perhaps stale, answer.
	const beyond =
		target !== null &&
		(recent.isError || (recent.data !== undefined && listed === undefined));
	const byId = useQuery({
		...runQueryOptions(target?.runId ?? ""),
		enabled: beyond,
		staleTime: 0,
	});
	const run = beyond ? (byId.data ?? listed) : listed;
	const read = beyond ? byId : recent;
	const live = isInFlight(run) ? run : undefined;
	const versionId = run?.network?.version_id ?? "";
	const version = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId),
		enabled: target !== null && versionId !== "",
	});
	const refusals: Record<string, string> = {
		"/problems/run-finished": t`The solve had finished, so it was not cancelled.`,
		"/problems/run-writing-results": t`The solve is writing its results, so it was not cancelled.`,
	};
	const cancel = useCancelRun({
		mutation: {
			onSuccess: (_, { id }) => {
				track("run_cancelled");
				if (!claimAnnouncement(queryClient, id)) return;
				const toastId = solveToastId(id);
				toast.add({
					id: toastId,
					title: t`Solve cancelled.`,
					actionProps: openSolve(project, name, id),
				});
			},
			onError: (error) => {
				const problem = problemOf(error);
				toast.add({
					title:
						refusals[problem?.type ?? ""] ??
						problem?.detail ??
						t`Could not cancel the solve. Try again.`,
					type: "error",
				});
			},
			onSettled: (_, __, { id }) =>
				Promise.all([
					queryClient.invalidateQueries({ queryKey: getListRunsQueryKey() }),
					queryClient.invalidateQueries({ queryKey: getGetRunQueryKey(id) }),
				]),
		},
	});
	// Every tab writes where Web Locks is missing.
	const writes =
		useDraftAccessOf({ project, name }) === "writer" || !("locks" in navigator);
	// Mounted in the shell, so it outlives the network page it was opened on.
	const route = useParams({ strict: false });
	const here =
		route.project === project &&
		route.name === name &&
		route.version === undefined;
	const lost = target !== null && (!writes || !here);
	useEffect(() => {
		if (lost) close();
	}, [lost, close]);
	const number = version.data?.version_number;
	const open = target !== null && (cancel.isPending || live !== undefined);
	const settled =
		target !== null &&
		!cancel.isPending &&
		live === undefined &&
		read.dataUpdatedAt >= target.at;
	useEffect(() => {
		if (settled) close();
	}, [settled, close]);
	const unread =
		target !== null &&
		!cancel.isPending &&
		read.isError &&
		read.errorUpdatedAt >= target.at;
	useEffect(() => {
		if (!unread) return;
		close();
		toast.add({
			title: t`Could not read the solve's status, so nothing was cancelled. Try again.`,
			type: "error",
		});
	}, [unread, close, t]);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next && !cancel.isPending) close();
			}}
		>
			<DialogContent initialFocus={keep}>
				<DialogHeader>
					<DialogTitle>{t`Cancel solve`}</DialogTitle>
				</DialogHeader>
				<div className="flex items-center justify-between gap-4 rounded-md bg-muted px-4 py-3">
					<span className="min-w-0 truncate">
						{number === undefined ? (
							name
						) : (
							<>
								{name}{" "}
								<span className="text-muted-foreground">
									· {t`v${i18n.number(number)}`}
								</span>
							</>
						)}
					</span>
					<span className="shrink-0 text-foreground-secondary">
						{run && <RunStatusLabel run={run} />}
					</span>
				</div>
				<DialogFooter>
					<Button
						variant="destructive"
						className="me-auto"
						disabled={cancel.isPending}
						onClick={() => {
							if (target === null || !here) return;
							void holdHandover(project, name, async () =>
								writesNetwork(project, name)
									? cancel
											.mutateAsync({ id: target.runId })
											.catch(() => undefined)
									: undefined,
							).finally(() => {
								if (useCancelSolve.getState().target === target) close();
							});
						}}
					>
						{t`Cancel solve`}
					</Button>
					<Button ref={keep} disabled={cancel.isPending} onClick={close}>
						{t`Keep solving`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
