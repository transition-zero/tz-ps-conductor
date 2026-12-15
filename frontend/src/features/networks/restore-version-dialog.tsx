import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListNetworkVersionsQueryKey,
	useRestoreNetworkVersion,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryKey } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useEffect, useRef, useState } from "react";
import { announceSaved, holdNetwork } from "@/features/drafts/draft-lock";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import {
	type RestoreTarget,
	useRestoreVersion,
} from "@/features/networks/use-restore-version";
import { track } from "@/features/product-tips/track";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { RotateCcwIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

export function RestoreVersionDialog() {
	const target = useRestoreVersion((state) => state.target);
	const close = useRestoreVersion((state) => state.close);
	const [busyTarget, setBusyTarget] = useState<RestoreTarget | null>(null);
	const isBusy = target !== null && busyTarget === target;
	// The dialog outlives the control that opened it, so a move to another page closes
	// a confirmation nobody answered. A confirmed one takes the new page as its own, so
	// it stays open to report its failure and no second restore starts beside it.
	const pathname = useRouterState({
		select: ({ location }) => location.pathname,
	});
	const openedAt = useRef<string>(undefined);
	useEffect(() => {
		if (target === null) openedAt.current = undefined;
		else if (openedAt.current === undefined || isBusy)
			openedAt.current = pathname;
		else if (openedAt.current !== pathname) close(target);
	}, [target, pathname, isBusy, close]);
	// A not-found page draws no dialog, so an unanswered confirmation would come back
	// on the next page that does.
	useEffect(
		() => () => {
			const held = useRestoreVersion.getState().target;
			if (held !== null) useRestoreVersion.getState().close(held);
		},
		[],
	);
	return (
		<Dialog
			open={target !== null}
			onOpenChange={(next) => {
				if (!next && !isBusy && target !== null) close(target);
			}}
		>
			<DialogContent showCloseButton={!isBusy}>
				{target && (
					<RestoreVersionForm
						key={`${target.project}/${target.name}/${target.version}`}
						target={target}
						isBusy={isBusy}
						onBusyChange={(busy) => setBusyTarget(busy ? target : null)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function RestoreVersionForm({
	target,
	isBusy,
	onBusyChange,
}: {
	target: RestoreTarget;
	isBusy: boolean;
	onBusyChange: (isBusy: boolean) => void;
}) {
	const { project, name, version } = target;
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const [problem, setProblem] = useState<string>();
	const access = useDraftAccessOf({ project, name });
	const isReader = access === "reader";
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const restoring = useQuery(
		getGetNetworkVersionQueryOptions(project, name, version),
	);
	const ifMatch = network.data?.version_id ?? "";
	const current = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, ifMatch),
		enabled: ifMatch !== "",
	});
	const restore = useRestoreNetworkVersion({
		request: { headers: { "If-Match": `"${ifMatch}"` } },
	});
	const closeTarget = useRestoreVersion((state) => state.close);
	const settle = useRestoreVersion((state) => state.settle);
	const close = () => closeTarget(target);
	useEffect(() => {
		if (isReader && !isBusy) close();
	});
	const n = restoring.data?.version_number;
	const from = n === undefined ? "" : i18n.number(n);

	const submit = async () => {
		onBusyChange(true);
		try {
			const held = await holdNetwork(project, name, send);
			if (!held.ran) setProblem(held.why);
			// After the hold, so what a watcher opens next does not meet this tab's lock.
			else if (held.value !== undefined) {
				settle({
					project,
					name,
					restored: version,
					written: held.value.version_id,
					origin: target.origin,
				});
				close();
			}
		} finally {
			onBusyChange(false);
		}
	};

	// Resolves the version the restore wrote, or undefined if it wrote none.
	const send = async () => {
		if (restoring.data === undefined) return undefined;
		setProblem(undefined);
		try {
			const restored = await restore.mutateAsync({
				project,
				name,
				versionId: version,
				data: {},
			});
			announceSaved(project, name);
			track("version_restored");
			const latest = i18n.number(current.data?.version_number ?? 0);
			toast.add({
				title: t`Saved v${i18n.number(restored.version_number)}`,
				description: t`${name} is back to how v${from} was. v${latest} stays in History.`,
				type: "success",
			});
			setProblem(undefined);
			void invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
			void queryClient.invalidateQueries({
				queryKey: getListProjectsQueryKey(),
			});
			return restored;
		} catch (error) {
			const refusal = problemOf(error);
			const stale =
				(error instanceof ApiError && error.status === 412) ||
				refusal?.type === "/problems/precondition-failed" ||
				refusal?.type === "/problems/version-conflict";
			if (!stale) {
				setProblem(
					refusal?.detail ?? t`Could not restore the version. Try again.`,
				);
				return undefined;
			}
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: getGetNetworkQueryKey(project, name),
				}),
				queryClient.invalidateQueries({
					queryKey: getListNetworkVersionsQueryKey(project, name),
				}),
			]);
			setProblem(
				t`Someone saved a newer version since you opened this. The versions are refreshed; restore again to write on top of it.`,
			);
			return undefined;
		}
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>{t`Restore v${from}?`}</DialogTitle>
				<DialogDescription>
					{current.data &&
						t`v${from} is saved as a new version on top of v${i18n.number(current.data.version_number)}. v${i18n.number(current.data.version_number)} stays in History.`}
				</DialogDescription>
			</DialogHeader>
			{problem !== undefined && (
				<p
					role="alert"
					className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{problem}
				</p>
			)}
			<DialogFooter>
				<Button variant="ghost" size="lg" disabled={isBusy} onClick={close}>
					{t`Cancel`}
				</Button>
				<Button
					size="lg"
					disabled={
						isBusy ||
						isReader ||
						restoring.data === undefined ||
						current.data === undefined ||
						// A restore of the current version would write a copy of it.
						version === ifMatch
					}
					onClick={() => void submit()}
				>
					<RotateCcwIcon />
					{t`Restore`}
				</Button>
			</DialogFooter>
		</>
	);
}
