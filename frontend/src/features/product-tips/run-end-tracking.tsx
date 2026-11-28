import { useQueryClient } from "@tanstack/react-query";
import { FailureReason } from "@tz-ps-conductor/sdk/generated/model/failureReason";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { useEffect } from "react";
import type { RunOutcome } from "./events";
import { track } from "./track";

const IN_FLIGHT = new Set(["queued", "running"]);
const FAILURE_REASONS = new Set<unknown>(Object.values(FailureReason));

const isRun = (value: unknown): value is Run =>
	typeof value === "object" &&
	value !== null &&
	"status" in value &&
	"id" in value;

const isRunQuery = ([key]: readonly unknown[]) =>
	typeof key === "string" && key.startsWith("/runs");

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
 * finished status in a run query, whichever screen polls it, counting the run queries
 * cached before it mounts. A run first seen finished never sends, and each run sends
 * once. */
export function RunEndTracking() {
	const queryClient = useQueryClient();
	useEffect(() => {
		const flying = new Set<string>();
		const ended = new Set<string>();
		const see = (data: unknown) => {
			for (const run of runsIn(data)) {
				if (ended.has(run.id)) {
					continue;
				}
				if (IN_FLIGHT.has(run.status)) {
					flying.add(run.id);
					continue;
				}
				ended.add(run.id);
				if (flying.delete(run.id)) {
					track("run_ended", {
						outcome:
							run.failure_reason === "infeasible"
								? "infeasible"
								: (run.status as RunOutcome),
						...(FAILURE_REASONS.has(run.failure_reason) && {
							reason: run.failure_reason as FailureReason,
						}),
					});
				}
			}
		};
		// Seeded without sending: the cache holds no order between queries, so a run
		// finished in any of them is ended, whatever another still shows.
		const cache = queryClient.getQueryCache();
		for (const query of cache.getAll()) {
			if (!isRunQuery(query.queryKey)) {
				continue;
			}
			for (const run of runsIn(query.state.data)) {
				(IN_FLIGHT.has(run.status) ? flying : ended).add(run.id);
			}
		}
		return cache.subscribe((event) => {
			if (
				event.type === "updated" &&
				event.action.type === "success" &&
				isRunQuery(event.query.queryKey)
			) {
				see(event.query.state.data);
			}
		});
	}, [queryClient]);
	return null;
}
