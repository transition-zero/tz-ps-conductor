import { takeOverDraft } from "@/features/drafts/draft-lock";
import { draftAccess } from "@/features/drafts/store";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";

export type TakeOverFrom = UsageEvents["draft_taken_over"]["from"];

/** `takeOverDraft`, counted once this tab has become the writer. */
export async function takeOver(
	project: string,
	network: string,
	from: TakeOverFrom | undefined,
): Promise<void> {
	await takeOverDraft(project, network);
	if (from !== undefined && draftAccess(project, network) === "writer")
		track("draft_taken_over", { from });
}
