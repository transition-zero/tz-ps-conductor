import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { notFound, useRouterState } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { type Ref, useEffect, useRef, useState } from "react";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { ReadFailed } from "@/features/networks/read-failed";
import { RefusalNotice } from "@/features/networks/refusal-notice";
import { isGone, networkOverviewQueryOptions } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { CustomStatisticPanelGone } from "@/features/statistics/custom-statistic-panel-gone";
import { useDeleteCustomStatistic } from "@/features/statistics/use-delete-custom-statistic";
import { askWhenSettled } from "@/features/statistics/use-return-focus";
import { useSaveCustomStatistics } from "@/features/statistics/use-save-custom-statistics";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

export function DeleteCustomStatisticDialog() {
	const { t } = useLingui();
	const target = useDeleteCustomStatistic((state) => state.target);
	const close = useDeleteCustomStatistic((state) => state.close);
	const session = useDeleteCustomStatistic((state) => state.session);
	const pathname = useRouterState({
		select: (state) => state.location.pathname,
	});
	const demoted =
		useDraftAccessOf({
			project: target?.project ?? "",
			name: target?.name ?? "",
		}) === "reader";
	// A confirm opened on one page must not delete from another, which a browser Back
	// can reach while it is open, nor from a tab that no longer writes the network.
	const left = target !== null && (target.path !== pathname || demoted);
	useEffect(() => {
		if (left) close(session);
	}, [left, close, session]);
	// Outlives `target` so the title and buttons do not change as the close animation plays.
	const [shown, setShown] = useState(target);
	if (target !== null && target !== shown) setShown(target);
	// The opening whose delete is being sent; one sent before Back closed its confirm
	// must not lock or unlock a confirm opened since.
	const [submittingIn, setSubmittingIn] = useState<number | null>(null);
	const submitting = submittingIn === session;
	const removed = useRef(false);
	const goneRef = useRef({ session: 0, gone: false });
	const reloadRef = useRef<Promise<void>>(undefined);
	const cancel = useRef<HTMLButtonElement>(null);
	// Heard first from Reload, then from the boundary, or from it alone on the next page
	// when the page's own Not found dropped this confirm; only the first says it.
	const sayGone = () => {
		const now = useDeleteCustomStatistic.getState();
		if (now.session !== session || now.target === null) return;
		toast.add({
			title: t`${now.target.name} no longer exists.`,
			type: "error",
		});
		close(session);
	};
	return (
		<Dialog
			open={target !== null && !left}
			onOpenChange={(next) => {
				if (!next && !submitting) close();
			}}
		>
			<DialogContent
				showCloseButton={false}
				className="sm:max-w-100"
				initialFocus={cancel}
				finalFocus={() => {
					if (shown === null) return false;
					const { project, name: network, statistic } = shown;
					const deleted = removed.current;
					removed.current = false;
					askWhenSettled(reloadRef.current, () => {
						const missing =
							goneRef.current.session === session && goneRef.current.gone;
						goneRef.current = { session, gone: false };
						return deleted || missing
							? { kind: "add", project, network }
							: { kind: "actions", project, network, statistic };
					});
					return false;
				}}
			>
				<DialogHeader>
					<DialogTitle>
						{shown !== null && t`Delete custom statistic ${shown.statistic}?`}
					</DialogTitle>
				</DialogHeader>
				{shown !== null && (
					<CustomStatisticPanelGone
						key={`${session}/${shown.project}/${shown.name}/${shown.statistic}`}
						onGone={sayGone}
					>
						<DeleteLoader
							project={shown.project}
							name={shown.name}
							statistic={shown.statistic}
							cancel={cancel}
							session={session}
							goneRef={goneRef}
							reloadRef={reloadRef}
							onGone={sayGone}
							onSubmittingChange={(next) =>
								setSubmittingIn((current) =>
									next ? session : current === session ? null : current,
								)
							}
							onDone={(deleted) => {
								// A result that arrives after its confirm closed moves no focus.
								const now = useDeleteCustomStatistic.getState();
								if (now.session === session && now.target !== null)
									removed.current = deleted;
								close(session);
							}}
						/>
					</CustomStatisticPanelGone>
				)}
			</DialogContent>
		</Dialog>
	);
}

interface DeleteProps {
	statistic: string;
	cancel: Ref<HTMLButtonElement>;
	session: number;
	goneRef: { current: { session: number; gone: boolean } };
	reloadRef: { current: Promise<void> | undefined };
	onGone: () => void;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: (deleted: boolean) => void;
}

function DeleteLoader({
	project,
	name,
	...props
}: DeleteProps & { project: string; name: string }) {
	const { t } = useLingui();
	const network = useQuery(networkOverviewQueryOptions(project, name));
	if (isGone(network.error)) throw notFound();
	if (network.data !== undefined)
		return <DeleteForm network={network.data} {...props} />;
	if (network.error)
		return (
			<ReadFailed
				title={t`Couldn't read the network.`}
				error={network.error}
				onRetry={() => void network.refetch()}
			/>
		);
	return <Skeleton className="h-8 w-full" />;
}

function DeleteForm({
	network,
	statistic,
	cancel,
	session,
	goneRef,
	reloadRef,
	onGone,
	onSubmittingChange,
	onDone,
}: DeleteProps & { network: Network }) {
	const { t } = useLingui();
	const { base, refusal, reloading, reloadBase, save } =
		useSaveCustomStatistics(network, onGone);
	const [submitting, setSubmitting] = useState(false);
	const [opened] = useState(() =>
		base.derived.find((each) => each.name === statistic),
	);
	const held = base.derived.find((each) => each.name === statistic);
	const gone = held === undefined;
	const changes =
		held === undefined || opened === undefined
			? []
			: [
					...(held.expression !== opened.expression
						? [t`Expression is now: ${held.expression}.`]
						: []),
					...((held.unit ?? "") !== (opened.unit ?? "")
						? [t`Unit is now: ${held.unit || "—"}.`]
						: []),
					...((held.description ?? "") !== (opened.description ?? "")
						? [t`Description is now: ${held.description || "—"}.`]
						: []),
				];
	const changed = changes.length > 0;
	useEffect(() => {
		goneRef.current = { session, gone };
	}, [gone, goneRef, session]);

	const reload = () => {
		const run = (async () => {
			const fresh = await reloadBase();
			if (fresh !== undefined)
				goneRef.current = {
					session,
					gone: !fresh.derived.some((each) => each.name === statistic),
				};
		})();
		reloadRef.current = run;
		void run.finally(() => {
			if (reloadRef.current === run) reloadRef.current = undefined;
		});
	};

	const remove = async () => {
		setSubmitting(true);
		onSubmittingChange(true);
		try {
			const saved = await save(
				base.derived.filter((each) => each.name !== statistic),
				t`Delete custom statistic ${statistic}`,
				t`Custom statistic deleted`,
			);
			if (saved) {
				track("custom_statistic_deleted");
				onDone(true);
			}
		} finally {
			setSubmitting(false);
			onSubmittingChange(false);
		}
	};

	return (
		<>
			{refusal !== undefined && (
				<RefusalNotice
					name={network.name}
					refusal={refusal}
					onReload={reload}
					busy={reloading || submitting}
				/>
			)}
			{gone && (
				<RefusalNotice
					name={network.name}
					refusal={{
						stale: false,
						detail: t`${statistic} is no longer in this network under that name.`,
					}}
				/>
			)}
			{changed && (
				<RefusalNotice
					name={network.name}
					refusal={{
						stale: false,
						detail: [
							t`${statistic} changed in the saved network.`,
							...changes,
						].join(" "),
					}}
				/>
			)}
			<DialogFooter>
				<Button
					ref={cancel}
					variant="outline"
					disabled={submitting}
					onClick={() => onDone(false)}
				>
					{t`Cancel`}
				</Button>
				<Button
					variant="destructive"
					disabled={submitting || reloading || gone || refusal?.stale === true}
					onClick={() => void remove()}
				>
					{changed ? t`Delete anyway` : t`Delete`}
				</Button>
			</DialogFooter>
		</>
	);
}
