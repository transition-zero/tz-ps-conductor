import type { useRender } from "@base-ui/react/use-render";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import type { RunStatus } from "@tz-ps-conductor/sdk/generated/model/runStatus";
import { type ComponentProps, useEffect, useState } from "react";
import { isClientError } from "#/lib/client-error";
import { StatusDot, StatusPill, type Tone } from "#/ui/components/status";
import {
	failureWords,
	formatElapsed,
	formatObjective,
	fullObjective,
	isInFlight,
	isPartlyConverged,
	PARTLY_CONVERGED,
} from "./run-format";

export const RUN_POLL_MS = 5_000;
export const LOG_POLL_MS = 2_000;

// A 4xx answer stops the poll, because the next poll gets the same answer.
export function pollWhile<Data>(isActive: (data: Data | undefined) => boolean) {
	return ({ state }: { state: { data: Data | undefined; error: unknown } }) =>
		isActive(state.data) && !isClientError(state.error) ? RUN_POLL_MS : false;
}

const TONE: Record<RunStatus, Tone> = {
	queued: "neutral",
	running: "active",
	succeeded: "success",
	failed: "danger",
	cancelled: "neutral",
};

function toneOf(run: Run): Tone {
	return isPartlyConverged(run) ? "warning" : TONE[run.status];
}

export function Elapsed({ since }: { since: string }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, []);
	return formatElapsed((now - Date.parse(since)) / 1_000);
}

function describeStatus(run: Run) {
	switch (run.status) {
		case "queued":
			return "Queued";
		case "running":
			return (
				<>
					Running · <Elapsed since={run.started_at ?? run.submitted_at} />
				</>
			);
		case "succeeded":
			return run.objective != null
				? `Succeeded · objective ${formatObjective(run.objective)}`
				: isPartlyConverged(run)
					? `Succeeded · ${PARTLY_CONVERGED}`
					: "Succeeded";
		case "failed":
			return run.failure_reason == null
				? "Failed"
				: `Failed · ${failureWords(run.failure_reason)}`;
		case "cancelled":
			return "Cancelled";
	}
}

export function RunDot({
	run,
	...props
}: Omit<ComponentProps<"span">, "children"> & { run: Run }) {
	return <StatusDot tone={toneOf(run)} pulse={isInFlight(run)} {...props} />;
}

export function RunPill({
	run,
	...props
}: Omit<useRender.ComponentProps<"span">, "children"> & { run: Run }) {
	return (
		<StatusPill
			tone={toneOf(run)}
			pulse={isInFlight(run)}
			title={
				run.status === "succeeded" && run.objective != null
					? `Objective ${fullObjective(run.objective)}`
					: run.warnings.map(({ detail }) => detail).join(" ") || undefined
			}
			{...props}
		>
			{describeStatus(run)}
		</StatusPill>
	);
}
