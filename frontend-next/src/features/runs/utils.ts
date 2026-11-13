import type { Run } from "@tz-ps-composer/sdk/generated/model/run";

export const isUnfinished = (
	run: Run,
): run is Run & { status: "queued" | "running" } =>
	run.status === "queued" || run.status === "running";
