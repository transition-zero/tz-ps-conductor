import { useSyncExternalStore } from "react";
import type { DraftRecord } from "@/features/drafts/record";
import { readDraftRecord, subscribeDrafts } from "@/features/drafts/store";

export function useDraftRecord(
	project: string,
	network: string,
	enabled = true,
): DraftRecord | undefined {
	return useSyncExternalStore(subscribeDrafts, () =>
		enabled ? readDraftRecord(project, network) : undefined,
	);
}
