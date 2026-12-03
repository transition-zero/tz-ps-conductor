import { forgetDrafts } from "@/features/drafts/store";
import {
	forgetChartList,
	forgetProjectChartLists,
} from "@/features/visualisation/use-chart-lists";

/**
 * Forgets a deleted network's draft and charts in this browser, so a network made later
 * under the same name starts clean.
 */
export function forgetNetworkOnDelete(project: string, name: string) {
	forgetChartList(project, name);
	return forgetDrafts(project, name);
}

/** Forgets the drafts and charts of every network in a deleted project. */
export function forgetProjectOnDelete(project: string) {
	forgetProjectChartLists(project);
	return forgetDrafts(project);
}
