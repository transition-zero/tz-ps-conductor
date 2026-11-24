import { RUN_POLL_MS } from "#/features/runs/run-status";
import { isClientError } from "#/lib/client-error";

// A 4xx answer stops the poll, because the next poll gets the same answer.
export function refetchLists({ state }: { state: { error: unknown } }) {
	return isClientError(state.error) ? false : RUN_POLL_MS;
}
