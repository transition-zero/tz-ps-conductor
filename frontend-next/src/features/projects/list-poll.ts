import { RUN_POLL_MS } from "@/features/runs/constants";
import { isClientError } from "@/lib/errors";

// A 4xx answer stops the poll, because the next poll gets the same answer.
export function refetchLists({ state }: { state: { error: unknown } }) {
	return isClientError(state.error) ? false : RUN_POLL_MS;
}
