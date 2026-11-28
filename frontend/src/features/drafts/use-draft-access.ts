import { useParams } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { draftAccess, subscribeDrafts } from "@/features/drafts/store";

/**
 * Whether the page may edit the network's draft: "earlier" on an earlier version,
 * "reader" while another tab holds the draft's lock, else "writer", the lock still
 * being asked for included.
 */
export function useDraftAccess(): "writer" | "reader" | "earlier" {
	const { project = "", name = "", version } = useParams({ strict: false });
	const access = useSyncExternalStore(subscribeDrafts, () =>
		draftAccess(project, name),
	);
	if (version !== undefined) return "earlier";
	return access === "reader" ? "reader" : "writer";
}
