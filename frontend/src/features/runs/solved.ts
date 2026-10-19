import type { VersionRef } from "#/features/versions/version-body";
import type { Run } from "#/sdk/generated/model/run";

// The network version a succeeded run wrote its results onto.
export function solvedFrom(run: Run): VersionRef | undefined {
	return run.status === "succeeded" &&
		run.network != null &&
		run.output_version_id != null
		? {
				project: run.network.project,
				network: run.network.name,
				version: run.output_version_id,
			}
		: undefined;
}
