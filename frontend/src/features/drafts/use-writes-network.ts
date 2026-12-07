import { accessWrites } from "@/features/drafts/draft-lock";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";

export function useWritesNetwork({
	project,
	name,
}: {
	project: string;
	name: string;
}): boolean {
	return accessWrites(useDraftAccessOf({ project, name }));
}
