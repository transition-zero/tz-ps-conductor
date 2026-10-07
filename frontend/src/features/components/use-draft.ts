import { useSyncExternalStore } from "react";
import type { Draft } from "./draft/draft";
import { readDraft, subscribeDrafts } from "./draft/store";

export function useDraft(project: string, network: string): Draft | undefined {
	return useSyncExternalStore(subscribeDrafts, () =>
		readDraft(project, network),
	);
}
