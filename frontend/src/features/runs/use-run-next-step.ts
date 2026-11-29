import { useQuery } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useResultsReplaced } from "@/features/runs/use-results-replaced";
import { useRunMethod } from "@/features/runs/use-run-method";

type RunNextStep =
	| { kind: "results"; versionId: string }
	| { kind: "open"; versionId: string; number: number | undefined };

// No step is offered until the method says what the run wrote: a method that writes
// inputs leaves a version to open, not results to view.
export function useRunNextStep(
	run: Run | undefined,
	project: string,
	name: string,
) {
	const method = useRunMethod(run, project, name);
	const replaced = useResultsReplaced(run, project, name);
	const versionId =
		run?.status === "succeeded" && !replaced
			? run.output_version_id
			: undefined;
	const opens = versionId != null && method?.writes === "inputs";
	const number = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, versionId ?? ""),
		enabled: opens,
	}).data?.version_number;
	const next: RunNextStep | undefined =
		versionId == null || method === undefined
			? undefined
			: opens
				? { kind: "open", versionId, number }
				: { kind: "results", versionId };
	return { method, replaced, next };
}
