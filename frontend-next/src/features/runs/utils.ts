import type { Run } from "@tz-ps-composer/sdk/generated/model/run";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isClientError } from "@/lib/errors";

export const isUnfinished = (
	run: Run,
): run is Run & { status: "queued" | "running" } =>
	run.status === "queued" || run.status === "running";

export const pollWhileUnfinished = ({
	state,
}: {
	state: { data?: { items: Run[] }; error: unknown };
}) =>
	state.data?.items.some(isUnfinished) && !isClientError(state.error)
		? RUN_POLL_MS
		: false;
