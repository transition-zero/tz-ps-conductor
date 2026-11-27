import { useLingui } from "@lingui/react/macro";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import type { ReactNode } from "react";
import { RunStatusLabelElapsed } from "@/features/runs/run-status-label";
import { formatElapsed } from "@/features/runs/utils";
import { cn } from "@/lib/utils";
import { CheckIcon, CircleAlertIcon, Loader2Icon } from "@/ui/icons";

type StepState = "done" | "current" | "pending" | "ended";

interface Step {
	label: string;
	state: StepState;
	detail?: ReactNode;
}

function useSteps(run: Run): Step[] {
	const { t, i18n } = useLingui();
	const clock = (iso: string) =>
		i18n.date(iso, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
	const soFar = (since: string) => (
		<>
			<RunStatusLabelElapsed since={since} /> {t`so far`}
		</>
	);
	const submitted: Step = {
		label: t`Submitted`,
		state: "done",
		detail: clock(run.submitted_at),
	};
	const started: Step =
		run.started_at == null
			? { label: t`Started`, state: "pending" }
			: { label: t`Started`, state: "done", detail: clock(run.started_at) };
	const finished: Step = { label: t`Finished`, state: "pending" };
	switch (run.status) {
		case "queued":
			return [
				submitted,
				{
					label: t`Queued`,
					state: "current",
					detail: soFar(run.submitted_at),
				},
				started,
				finished,
			];
		case "running":
			return [
				submitted,
				{ ...started, state: "done" },
				{
					label: t`Running`,
					state: "current",
					detail: soFar(run.started_at ?? run.submitted_at),
				},
				finished,
			];
	}
	const ended: Step = {
		label:
			run.status === "failed"
				? t`Failed`
				: run.status === "cancelled"
					? t`Cancelled`
					: t`Finished`,
		state: run.status === "succeeded" ? "done" : "ended",
	};
	if (run.finished_at != null) {
		const from = Date.parse(run.started_at ?? run.submitted_at);
		const took = formatElapsed(
			(Date.parse(run.finished_at) - from) / 1000,
			i18n,
		);
		ended.detail = `${clock(run.finished_at)} · ${took}`;
	}
	return [
		submitted,
		run.started_at == null ? { ...started, detail: t`Did not start` } : started,
		ended,
	];
}

const MARK: Record<StepState, ReactNode> = {
	done: <CheckIcon className="size-3.5 text-success" />,
	current: (
		<Loader2Icon className="size-3.5 text-brand motion-safe:animate-spin" />
	),
	pending: (
		<span className="size-3.5 rounded-full border border-border-strong" />
	),
	ended: <CircleAlertIcon className="size-3.5 text-destructive" />,
};

export function RunTimeline({ run }: { run: Run }) {
	const { t } = useLingui();
	const steps = useSteps(run);
	return (
		<ol
			aria-label={t`Timeline`}
			className={cn(
				"grid gap-2",
				steps.length === 4 ? "sm:grid-cols-4" : "sm:grid-cols-3",
			)}
		>
			{steps.map((step) => (
				<li
					key={step.label}
					aria-current={step.state === "current" ? "step" : undefined}
					className={cn(
						"flex flex-col gap-1.5 rounded-lg border px-3 py-2.5",
						step.state === "current"
							? "border-brand-line bg-brand-soft"
							: "bg-background",
					)}
				>
					<span className="flex items-center justify-between gap-2">
						{MARK[step.state]}
						<span className="text-xs text-muted-foreground tabular-nums">
							{step.detail}
						</span>
					</span>
					<span
						className={cn(
							"text-sm",
							step.state === "pending" && "text-muted-foreground",
						)}
					>
						{step.label}
					</span>
				</li>
			))}
		</ol>
	);
}
