import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { Elapsed, useDuration } from "@/components/elapsed";
import { TrayRow } from "@/components/tray-row";
import { useDismissedRuns } from "@/features/runs/use-dismissed-runs";
import { useFailureWords } from "@/features/runs/use-failure-words";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { isInFlight, isPartlyConverged } from "@/features/runs/utils";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import {
	CircleAlertIcon,
	CircleCheckIcon,
	CircleDashedIcon,
	Loader2Icon,
} from "@/ui/icons";

export function RunTrayRow({ run, onView }: { run: Run; onView: () => void }) {
	const { t } = useLingui();
	const labels = useRunStatusLabels();
	const failures = useFailureWords();
	const duration = useDuration();
	const ago = useRelativeTime();
	const dismissRuns = useDismissedRuns((state) => state.dismiss);

	const { network } = run;
	const name = network?.name;
	const project = network?.project;
	const began = run.started_at ?? run.submitted_at;
	const when = ago(run.finished_at ?? began);

	const view = network && (
		<Link
			to="/projects/$project/networks/$name/solve"
			params={{ project: network.project, name: network.name }}
			search={{ run: run.id }}
			// Without cn the base's transparent border outranks the outline's.
			className={cn(
				buttonVariants({
					variant: run.status === "succeeded" ? "default" : "outline",
					size: "sm",
				}),
			)}
			onClick={(event) => {
				// A modified click opens the run elsewhere and leaves this page as it is.
				if (
					event.metaKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.button !== 0
				)
					return;
				if (!isInFlight(run)) dismissRuns([run.id]);
				onView();
			}}
		>
			{t`View`}
		</Link>
	);
	const dismiss = (
		<Button variant="ghost" size="sm" onClick={() => dismissRuns([run.id])}>
			{t`Dismiss`}
		</Button>
	);

	if (isInFlight(run))
		return (
			<TrayRow
				icon={
					run.status === "queued" ? (
						<CircleDashedIcon className="text-muted-foreground" />
					) : (
						<Loader2Icon className="animate-spin text-brand" />
					)
				}
				title={name ? t`Solving ${name}` : t`Workflow run`}
				action={view}
			>
				<span className="text-foreground-secondary tabular-nums">
					{labels[run.status]} · <Elapsed since={began} />
				</span>
				{project && (
					<span className="text-muted-foreground">{t`in ${project}`}</span>
				)}
			</TrayRow>
		);

	if (run.status === "failed") {
		const { title, meaning } = failures[run.failure_reason ?? "unknown"];
		return (
			<TrayRow
				className="bg-destructive/5"
				icon={<CircleAlertIcon className="text-destructive" />}
				title={name ? t`Couldn't solve ${name}` : t`Workflow run`}
				action={
					<>
						{dismiss}
						{view}
					</>
				}
			>
				<span className="text-destructive">{t`${title}. ${meaning}`}</span>
				<span className="text-muted-foreground">
					{project ? t`in ${project} · ${when}` : when}
				</span>
			</TrayRow>
		);
	}

	if (run.status === "succeeded") {
		const took = duration(
			(Date.parse(run.finished_at ?? began) - Date.parse(began)) / 1000,
		);
		return (
			<TrayRow
				icon={<CircleCheckIcon className="text-success" />}
				title={name ? t`Solved ${name}` : t`Workflow run`}
				action={
					<>
						{dismiss}
						{view}
					</>
				}
			>
				<span className="text-foreground-secondary tabular-nums">
					{run.finished_at ? t`Took ${took} · ${when}` : when}
					{isPartlyConverged(run) && (
						<>
							{" · "}
							<span className="text-warning-text">{t`partly converged`}</span>
						</>
					)}
				</span>
			</TrayRow>
		);
	}

	return (
		<TrayRow
			icon={<CircleDashedIcon className="text-muted-foreground" />}
			title={name ?? t`Workflow run`}
			action={dismiss}
		>
			<span className="text-foreground-secondary">{labels.cancelled}</span>
		</TrayRow>
	);
}
