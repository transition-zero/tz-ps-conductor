import { useLingui } from "@lingui/react/macro";
import type { FailureReason } from "@tz-ps-conductor/sdk/generated/model";

export interface FailureWords {
	// Follows "Failed · ", so it starts in lower case.
	short: string;
	title: string;
	meaning: string;
}

export function useFailureWords(): Record<FailureReason, FailureWords> {
	const { t } = useLingui();
	return {
		infeasible: {
			short: t`infeasible`,
			title: t`Infeasible`,
			meaning: t`The solver found no dispatch that meets every constraint.`,
		},
		timed_out: {
			short: t`timed out`,
			title: t`Timed out`,
			meaning: t`The solve ran past its time limit and was stopped.`,
		},
		solver_not_provisioned: {
			short: t`solver not provisioned`,
			title: t`Solver not provisioned`,
			meaning: t`The solver this run asked for is not installed where it ran.`,
		},
		transport_not_configured: {
			short: t`transport not configured`,
			title: t`Transport not configured`,
			meaning: t`The server has no way set up to send a run to a solver.`,
		},
		no_solver_found: {
			short: t`no solver found`,
			title: t`No solver found`,
			meaning: t`No solver that can run this method was found.`,
		},
		dispatch_error: {
			short: t`dispatch error`,
			title: t`Dispatch error`,
			meaning: t`The run could not be handed to a solver.`,
		},
		storage_error: {
			short: t`storage error`,
			title: t`Storage error`,
			meaning: t`The network or its results could not be read or written.`,
		},
		solver_error: {
			short: t`solver error`,
			title: t`Solver error`,
			meaning: t`The solver stopped with an error.`,
		},
		retries_exhausted: {
			short: t`retries exhausted`,
			title: t`Retries exhausted`,
			meaning: t`The run failed on every attempt it was allowed.`,
		},
		out_of_memory: {
			short: t`out of memory`,
			title: t`Out of memory`,
			meaning: t`The solve ran out of memory.`,
		},
		unknown: {
			short: t`unknown failure`,
			title: t`Unknown failure`,
			meaning: t`The server could not say why the run failed.`,
		},
		invalid: {
			short: t`invalid network`,
			title: t`Invalid network`,
			meaning: t`The network cannot be solved as it stands.`,
		},
	};
}
