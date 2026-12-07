import { useParams } from "@tanstack/react-router";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";

/**
 * Whether the page may edit the network's draft: "earlier" on an earlier version,
 * "pending" while the draft's lock is asked for, "reader" while another tab holds it,
 * else "writer".
 */
export function useDraftAccess(): "writer" | "reader" | "pending" | "earlier" {
	const { project = "", name = "", version } = useParams({ strict: false });
	const access = useDraftAccessOf({ project, name });
	if (version !== undefined) return "earlier";
	// Before the layout's claim, the lock has not yet answered.
	return access ?? ("locks" in navigator ? "pending" : "writer");
}
