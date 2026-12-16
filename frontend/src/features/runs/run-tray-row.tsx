import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { Elapsed, useDuration } from "@/components/elapsed";
import {
	TrayRow,
	TrayRowSpinner,
	trayRowActionClassName,
} from "@/components/tray-row";
import { useDismissedRuns } from "@/features/runs/use-dismissed-runs";
import { useFailureWords } from "@/features/runs/use-failure-words";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import { isInFlight, isPartlyConverged } from "@/features/runs/utils";
import { useRelativeTime } from "@/lib/relative-time";
import {
	CircleAlertIcon,
	CircleCheckIcon,
	CircleDashedIcon,
	CircleSlashIcon,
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

	// A network the server no longer holds has no solve page, so its run links nowhere.
	// Only a run still solving reaches here with one; an ended one is left out of the tray.
	const view = network && !run.is_network_absent && (
		<Link
			to="/projects/$project/networks/$name/solve"
			params={{ project: network.project, name: network.name }}
			search={{ run: run.id }}
			className={trayRowActionClassName}
			onClick={(event) => {
				// A modified click opens the run elsewhere and leaves this page as it is.
				if (
					event.metaKey ||
					event.ctrlKey ||
					event.shiftKey ||
					event.button !== 0
				)
					return;
				onView();
			}}
		>
			{t`View`}
		</Link>
	);
	const dismiss = () => dismissRuns([run.id]);

	if (isInFlight(run))
		return (
			<TrayRow
				icon={
					run.status === "queued" ? (
						<CircleDashedIcon className="text-muted-foreground" />
					) : (
						<TrayRowSpinner />
					)
				}
				title={name ? t`Solving ${name}` : t`Workflow run`}
				action={view}
			>
				<span className="truncate tabular-nums">
					{labels[run.status]} · <Elapsed since={began} />
					{project && <> · {t`in ${project}`}</>}
				</span>
			</TrayRow>
		);

	if (run.status === "failed") {
		const { title, meaning } = failures[run.failure_reason ?? "unknown"];
		return (
			<TrayRow
				failed
				icon={<CircleAlertIcon className="text-destructive" />}
				title={name ? t`Couldn't solve ${name}` : t`Workflow run`}
				action={view}
				onDismiss={dismiss}
			>
				<span className="text-destructive">{t`${title}. ${meaning}`}</span>
				<span className="truncate">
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
				action={view}
				onDismiss={dismiss}
			>
				<span className="truncate tabular-nums">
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
			icon={<CircleSlashIcon className="text-muted-foreground" />}
			title={name ?? t`Workflow run`}
			onDismiss={dismiss}
		>
			<span className="truncate">{labels.cancelled}</span>
		</TrayRow>
	);
}
