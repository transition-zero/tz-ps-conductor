import { FailureReason } from "@tz-ps-conductor/sdk/generated/model/failureReason";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import type { RunOutcome } from "./events";

const FAILURE_REASONS = new Set<unknown>(Object.values(FailureReason));

/** The `run_ended` properties of a finished run. */
export const runEndProperties = (run: Run) => ({
	outcome:
		run.failure_reason === "infeasible"
			? ("infeasible" as const)
			: (run.status as RunOutcome),
	...(FAILURE_REASONS.has(run.failure_reason) && {
		reason: run.failure_reason as FailureReason,
	}),
});
