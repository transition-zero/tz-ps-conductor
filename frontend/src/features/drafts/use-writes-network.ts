import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";

// It holds the network's lock, or the browser has no Web Locks, where every tab writes.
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
