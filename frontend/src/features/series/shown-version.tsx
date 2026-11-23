import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import { getGetNetworkVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { shortId } from "#/lib/short-id";
import { Badge } from "#/ui/components/badge";

// An output is never edited, and nor is any series of a version that is not the
// network's current one, whoever opens it.
export function isReadOnly(
	field: FieldDescription,
	shown: string | null | undefined,
	current: string | null | undefined,
): boolean {
	return field.is_output || shown !== current;
}

export function ReadOnlyBadge() {
	return <Badge variant="secondary">Read-only</Badge>;
}

export function ShownVersion({
	project,
	network,
	versionId,
}: {
	project: string;
	network: string;
	versionId: string;
}) {
	const version = useQuery(
		getGetNetworkVersionQueryOptions(project, network, versionId),
	);
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	if (version.data === undefined) {
		return version.isError ? <span>Version {shortId(versionId)}</span> : null;
	}
	const { authoring_run_id: run, version_number: number } = version.data;
	if (run == null) {
		return (
			<span>{isHistoryKept ? `Version ${number}` : "Current version"}</span>
		);
	}
	return (
		<span>
			Output of run{" "}
			<Link to="/runs/$id" params={{ id: run }} className="text-link">
				{shortId(run)}
			</Link>
			, {isHistoryKept ? `version ${number}` : "current version"}
		</span>
	);
}
