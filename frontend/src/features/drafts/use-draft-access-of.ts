import { useSyncExternalStore } from "react";
import {
	type DraftAccess,
	draftAccess,
	subscribeDrafts,
} from "@/features/drafts/store";

/**
 * Whether this tab may edit the network's draft, read from the lock, not the route:
 * undefined where no claim governs the network, as outside its pages.
 */
export function useDraftAccessOf({
	project,
	name,
}: {
	project: string;
	name: string;
}): DraftAccess | undefined {
	return useSyncExternalStore(subscribeDrafts, () =>
		draftAccess(project, name),
	);
}
