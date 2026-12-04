import { forgetDrafts } from "@/features/drafts/store";

/**
 * Forgets a deleted network's draft in this browser, so a network made later under the
 * same name starts clean.
 */
export function forgetNetworkOnDelete(project: string, name: string) {
	return forgetDrafts(project, name);
}

/** Forgets the drafts of every network in a deleted project. */
export function forgetProjectOnDelete(project: string) {
	return forgetDrafts(project);
}
