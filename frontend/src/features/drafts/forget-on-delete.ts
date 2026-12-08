import { forgetDrafts } from "@/features/drafts/store";

/**
 * Forgets a deleted network's draft in this browser, so a network made later under the
 * same name starts clean. `sentAt` is when the delete was sent.
 */
export function forgetNetworkOnDelete(
	project: string,
	name: string,
	sentAt: number,
) {
	return forgetDrafts(project, name, sentAt);
}

/** Forgets the drafts of every network in a deleted project. */
export function forgetProjectOnDelete(project: string) {
	return forgetDrafts(project);
}
