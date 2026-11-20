import { useQuery } from "@tanstack/react-query";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type DraftRecord, restsOn } from "@/features/drafts/record";
import { useDraftRecord } from "@/features/drafts/use-draft-record";

// The draft while the network has gained a version since it was drafted: `target` is
// the version it would be re-applied on.
export function useStaleDraft(
	project: string,
	name: string,
): { record: DraftRecord; target: string } | undefined {
	const record = useDraftRecord(project, name);
	const target = useQuery(getGetNetworkQueryOptions(project, name)).data
		?.version_id;
	return record === undefined || target == null || restsOn(record, target)
		? undefined
		: { record, target };
}
