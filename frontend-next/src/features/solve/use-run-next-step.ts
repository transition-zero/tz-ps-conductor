import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useRunMethod } from "@/features/runs/use-run-method";
import { useResultsReplaced } from "@/features/solve/use-results-replaced";

// A method that writes inputs leaves a version to open, not results to view.
export function useRunNextStep(
	run: Run | undefined,
	project: string,
	name: string,
) {
	const method = useRunMethod(run, project, name);
	const replaced = useResultsReplaced(run, project, name);
	const versionId = run?.output_version_id;
	const writesInputs = method?.writes === "inputs";
	const next =
		run?.status !== "succeeded" || versionId == null || replaced
			? undefined
			: { versionId, writesInputs };
	return { method, replaced, writesInputs, next };
}
