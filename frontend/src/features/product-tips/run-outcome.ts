import type { QueryClient } from "@tanstack/react-query";
import { FailureReason } from "@tz-ps-conductor/sdk/generated/model/failureReason";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import type { RunOutcome, UsageEvents } from "./events";

const FAILURE_REASONS = new Set<unknown>(Object.values(FailureReason));

const endsSent = new WeakMap<QueryClient, Set<string>>();

function durationOf({
	started_at,
	finished_at,
}: Run): UsageEvents["run_ended"]["duration"] {
	const seconds =
		(Date.parse(finished_at ?? "") - Date.parse(started_at ?? "")) / 1000;
	if (!(seconds >= 0)) return undefined;
	if (seconds < 60) return "under_1m";
	if (seconds < 600) return "1m_10m";
	return seconds < 3600 ? "10m_1h" : "over_1h";
}

export const runEndProperties = (run: Run) => {
	const duration = durationOf(run);
	return {
		outcome:
			run.failure_reason === "infeasible"
				? ("infeasible" as const)
				: (run.status as RunOutcome),
		...(FAILURE_REASONS.has(run.failure_reason) && {
			reason: run.failure_reason as FailureReason,
		}),
		...(duration && { duration }),
	};
};

/** True the first time it is called for a run, so every sender of `run_ended` sends it
 * once per run between them. */
export function claimRunEnd(queryClient: QueryClient, id: string): boolean {
	const sent = endsSent.get(queryClient) ?? new Set<string>();
	endsSent.set(queryClient, sent);
	if (sent.has(id)) return false;
	sent.add(id);
	return true;
}
