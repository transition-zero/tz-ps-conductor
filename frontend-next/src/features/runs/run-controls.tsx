import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-composer/sdk/client";
import type { Run } from "@tz-ps-composer/sdk/generated/model";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { useCancelRun } from "@tz-ps-composer/sdk/generated/runs/runs";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { PlayIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";
import { isInFlight, latestRunQueryOptions, useLatestRun } from "./latest-run";

function useSecondsSince(startedAt: string | null | undefined) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (!startedAt) return;
		setNow(Date.now());
		const id = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(id);
	}, [startedAt]);
	return startedAt ? Math.max(0, (now - Date.parse(startedAt)) / 1000) : 0;
}

function useRunWords(run: Run): [string, string | null] {
	const { t, i18n } = useLingui();
	const running = run.status === "running" ? run.started_at : null;
	const whole = Math.floor(useSecondsSince(running));
	const h = i18n.number(Math.floor(whole / 3600));
	const m = i18n.number(Math.floor((whole % 3600) / 60));
	const s = i18n.number(whole % 60);
	const clock =
		whole >= 3600 ? t`${h}h ${m}m` : whole >= 60 ? t`${m}m ${s}s` : t`${s}s`;
	switch (run.status) {
		case "queued":
			return [t`Queued`, null];
		case "running":
			return [t`Running`, running ? t`· ${clock}` : null];
		case "succeeded":
			return [t`Succeeded`, null];
		case "failed":
			return [t`Failed`, null];
		case "cancelled":
			return [t`Cancelled`, null];
	}
}

function RunWords({ run }: { run: Run }) {
	const [word, clock] = useRunWords(run);
	return (
		<>
			{word}
			{clock && (
				<>
					{" "}
					<span className="text-muted-foreground tabular-nums">{clock}</span>
				</>
			)}
		</>
	);
}

const DOT: Record<Run["status"], string> = {
	queued: "bg-warning",
	running: "bg-warning motion-safe:animate-pulse",
	succeeded: "bg-success",
	failed: "bg-destructive",
	cancelled: "bg-muted-foreground",
};

function problemType(error: unknown) {
	return error instanceof ApiError
		? (error.body as { type?: string; detail?: string } | null)
		: null;
}

function CancelSolve({
	run,
	project,
	name,
}: {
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
	// The callbacks sit on the mutation, not on mutate(), because this button unmounts
	// as soon as the run reads cancelled.
	const cancel = useCancelRun({
		mutation: {
			onSuccess: () => toast.add({ title: t`Solve cancelled.` }),
			onError: (error) => {
				const problem = problemType(error);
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
						{name}
						{number !== undefined && (
							<span className="text-muted-foreground">
								{" "}
								{t`· v${i18n.number(number)}`}
							</span>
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
	const { t } = useLingui();
	const run = useLatestRun(project, name);
	const solve = {
		to: "/projects/$project/networks/$name/solve",
		params: { project, name },
	} as const;
	return (
		<>
			{run && (
				<Link
					{...solve}
					className={buttonVariants({
						variant: "ghost",
						className: "rounded-full",
					})}
				>
					<span
						aria-hidden
						className={cn("size-2 rounded-full", DOT[run.status])}
					/>
					<RunWords run={run} />
				</Link>
			)}
			{isInFlight(run) && run ? (
				<CancelSolve run={run} project={project} name={name} />
			) : (
				<Link {...solve} className={buttonVariants()}>
					<PlayIcon className="fill-current" />
					{t`Solve`}
				</Link>
			)}
		</>
	);
}
