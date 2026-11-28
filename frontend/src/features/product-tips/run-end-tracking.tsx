import { useQueryClient } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { useEffect } from "react";
import type { RunOutcome } from "./events";
import { track } from "./track";

const IN_FLIGHT = new Set(["queued", "running"]);

const isRun = (value: unknown): value is Run =>
	typeof value === "object" &&
	value !== null &&
	"status" in value &&
	"id" in value;

function runsIn(data: unknown): Run[] {
	if (Array.isArray(data)) {
		return data.filter(isRun);
	}
	if (typeof data !== "object" || data === null) {
		return [];
	}
	if ("items" in data && Array.isArray(data.items)) {
		return data.items.filter(isRun);
	}
	return isRun(data) ? [data] : [];
}

/** Sends `run_ended` for any run this session sees go from queued or running to a
 * finished status in a run query, whichever screen polls it. A run first seen
 * finished sends nothing, and each run sends once. */
export function RunEndTracking() {
	const queryClient = useQueryClient();
	useEffect(() => {
		const flying = new Set<string>();
		const ended = new Set<string>();
		return queryClient.getQueryCache().subscribe((event) => {
			const key = event.query.queryKey[0];
			if (
				event.type !== "updated" ||
				event.action.type !== "success" ||
				typeof key !== "string" ||
				!key.startsWith("/runs")
			) {
				return;
			}
			for (const run of runsIn(event.query.state.data)) {
				if (ended.has(run.id)) {
					continue;
				}
				if (IN_FLIGHT.has(run.status)) {
					flying.add(run.id);
				} else if (flying.delete(run.id)) {
					ended.add(run.id);
					track("run_ended", {
						outcome:
							run.failure_reason === "infeasible"
								? "infeasible"
								: (run.status as RunOutcome),
						...(run.failure_reason != null && { reason: run.failure_reason }),
					});
				}
			}
		});
	}, [queryClient]);
	return null;
}
