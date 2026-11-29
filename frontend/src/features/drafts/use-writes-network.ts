import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";

/**
 * Whether this tab writes the network: it holds its lock, or the browser has no Web
 * Locks, where every tab writes.
 */
export function useWritesNetwork({
	project,
	name,
}: {
	project: string;
	name: string;
}): boolean {
	const access = useDraftAccessOf({ project, name });
	return (
		access === "writer" || (access === undefined && !("locks" in navigator))
	);
}
