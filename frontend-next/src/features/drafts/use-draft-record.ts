import { useSyncExternalStore } from "react";
import type { DraftRecord } from "@/features/drafts/record";
import { readDraftRecord, subscribeDrafts } from "@/features/drafts/store";

export function useDraftRecord(
	project: string,
	network: string,
): DraftRecord | undefined {
	return useSyncExternalStore(subscribeDrafts, () =>
		readDraftRecord(project, network),
	);
}
