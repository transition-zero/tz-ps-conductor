import type { Run } from "@tz-ps-composer/sdk/generated/model";

export function isInFlight(run: Run | undefined): run is Run {
	return run?.status === "queued" || run?.status === "running";
}
