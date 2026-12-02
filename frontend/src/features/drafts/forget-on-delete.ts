import { forgetDrafts } from "@/features/drafts/store";
import {
	forgetChartList,
	forgetProjectChartLists,
} from "@/features/visualisation/use-chart-lists";

// A network made later under the same name must not find the deleted one's draft or
// charts in this browser.
export function forgetNetworkOnDelete(project: string, name: string) {
	forgetChartList(project, name);
	return forgetDrafts(project, name);
}

export function forgetProjectOnDelete(project: string) {
	forgetProjectChartLists(project);
	return forgetDrafts(project);
}
