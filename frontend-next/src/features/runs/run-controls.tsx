import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-composer/sdk/generated/model";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { useCancelRun } from "@tz-ps-composer/sdk/generated/runs/runs";
import { type Ref, useRef, useState, useSyncExternalStore } from "react";
import { isInFlight } from "@/features/runs/is-in-flight";
import { latestRunQueryOptions } from "@/features/runs/latest-run-query-options";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { SolveButton } from "@/features/runs/solve-dialog/solve-button";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { problemOf } from "@/lib/errors";
import { Button, buttonVariants } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { toast } from "@/ui/toast";

const everySecond = (tick: () => void) => {
	const id = setInterval(tick, 1000);
	return () => clearInterval(id);
};

function Elapsed({ since }: { since: string }) {
	const { t, i18n } = useLingui();
	const whole = useSyncExternalStore(everySecond, () =>
		Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 1000)),
	);
	const h = i18n.number(Math.floor(whole / 3600));
	const m = i18n.number(Math.floor((whole % 3600) / 60));
	const s = i18n.number(whole % 60);
	return whole >= 3600
		? t`${h}h ${m}m`
		: whole >= 60
			? t`${m}m ${s}s`
			: t`${s}s`;
}

function RunWords({ run }: { run: Run }) {
	const { t } = useLingui();
	const labels = useRunStatusLabels();
	return run.status === "running" && run.started_at ? (
		<>
			{t`Running`}{" "}
			<span className="text-muted-foreground tabular-nums">
				· <Elapsed since={run.started_at} />
			</span>
		</>
	) : (
		labels[run.status]
	);
}

function CancelSolve({
	ref,
	run,
	project,
	name,
}: {
	ref: Ref<HTMLButtonElement>;
	run: Run;
	project: string;
	name: string;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const keep = useRef<HTMLButtonElement>(null);
	const versionId = run.network?.version_id ?? "";
	const version = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId),
		enabled: open && versionId !== "",
	});
	const refusals: Record<string, string> = {
		"/problems/run-finished": t`The solve had finished, so it was not cancelled.`,
		"/problems/run-writing-results": t`The solve is writing its results, so it was not cancelled.`,
	};
	const cancel = useCancelRun({
		mutation: {
			onSuccess: () => toast.add({ title: t`Solve cancelled.` }),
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
			onSettled: () =>
				queryClient.invalidateQueries({
					queryKey: latestRunQueryOptions(project, name).queryKey,
				}),
		},
	});
	const number = version.data?.version_number;

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<Button
				ref={ref}
				variant="outline"
				disabled={cancel.isPending}
				onClick={() => setOpen(true)}
			>
				{t`Cancel solve`}
			</Button>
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
						<RunWords run={run} />
					</span>
				</div>
				<DialogFooter>
					<Button
						variant="destructive"
						className="me-auto"
						onClick={() => {
							setOpen(false);
							cancel.mutate({ id: run.id });
						}}
					>
						{t`Cancel solve`}
					</Button>
					<Button ref={keep} onClick={() => setOpen(false)}>
						{t`Keep solving`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function RunControls({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { data } = useQuery(latestRunQueryOptions(project, name));
	const run = data?.items[0];
	const shown = useRef<HTMLButtonElement | null>(null);
	const focusOnSwap = (button: HTMLButtonElement | null) => {
		if (button === null) return;
		if (
			shown.current !== null &&
			shown.current !== button &&
			document.activeElement === document.body
		) {
			button.focus();
		}
		shown.current = button;
	};
	return (
		<>
			{run && (
				<Link
					to="/projects/$project/networks/$name/solve"
					params={{ project, name }}
					className={buttonVariants({
						variant: "ghost",
						className: "rounded-full",
					})}
				>
					<RunStatusDot status={run.status} />
					<RunWords run={run} />
				</Link>
			)}
			{isInFlight(run) ? (
				<CancelSolve
					ref={focusOnSwap}
					run={run}
					project={project}
					name={name}
				/>
			) : (
				<SolveButton ref={focusOnSwap} project={project} name={name} />
			)}
		</>
	);
}
