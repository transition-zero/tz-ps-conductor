import { useQuery } from "@tanstack/react-query";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { NetworkStatus } from "#/features/networks/network-status";
import { useRunMethod } from "#/features/runs/run-method";
import { StatusPill } from "#/ui/components/status";
import { RunResultsLink } from "./version-components";

// A version a run solved holds no results itself: the run wrote them to a child.
export function VersionStatus({
	version,
	versions,
}: {
	version: NetworkVersion;
	versions: readonly NetworkVersion[];
}) {
	const written = versions
		.filter(
			(other) =>
				other.parent_version_id === version.version_id &&
				other.authoring_run_id != null,
		)
		.sort((a, b) => b.version_number - a.version_number)[0];
	if (
		(version.status ?? "not_run") !== "not_run" ||
		written?.authoring_run_id == null
	) {
		return <NetworkStatus status={version.status} />;
	}
	return (
		<RunWrote
			runId={written.authoring_run_id}
			number={written.version_number}
			status={version.status}
		/>
	);
}

function RunWrote({
	runId,
	number,
	status,
}: {
	runId: string;
	number: number;
	status: NetworkVersion["status"];
}) {
	const { data: run } = useQuery(getGetRunQueryOptions(runId));
	return run === undefined ? (
		<NetworkStatus status={status} />
	) : (
		<RunPill run={run} number={number} />
	);
}

function RunPill({ run, number }: { run: Run; number: number }) {
	const method = useRunMethod(run);
	const ran = method === undefined ? "Run" : `${method.label} run`;
	return (
		<RunResultsLink run={run} className="hover:underline">
			<StatusPill tone="muted">{`${ran} in v${number}`}</StatusPill>
		</RunResultsLink>
	);
}
