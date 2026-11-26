import { useQuery } from "@tanstack/react-query";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type DraftRecord, restsOn } from "@/features/drafts/record";
import { draftKey } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useSaveVersion } from "@/features/drafts/use-save-version";

// The draft while the network has gained a version since it was drafted: `target` is
// the version it would be re-applied on. Another tab's version is read whenever this
// tab regains focus while a draft is open.
export function useStaleDraft(
	project: string,
	name: string,
	enabled = true,
): { record: DraftRecord; target: string } | undefined {
	const record = useDraftRecord(project, name, enabled);
	const saving = useSaveVersion(
		(state) => state.saving === draftKey(project, name),
	);
	const target = useQuery({
		...getGetNetworkQueryOptions(project, name),
		refetchOnWindowFocus: record === undefined ? true : "always",
	}).data?.version_id;
	return record === undefined ||
		target == null ||
		saving ||
		restsOn(record, target)
		? undefined
		: { record, target };
}
