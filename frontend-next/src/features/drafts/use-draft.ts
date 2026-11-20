import { useSyncExternalStore } from "react";
import type { Draft } from "@/features/drafts/draft";
import { readDraft, subscribeDrafts } from "@/features/drafts/store";

export function useDraft(project: string, network: string): Draft | undefined {
	return useSyncExternalStore(subscribeDrafts, () =>
		readDraft(project, network),
	);
}
