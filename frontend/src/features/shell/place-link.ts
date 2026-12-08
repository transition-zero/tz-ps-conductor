import { linkOptions } from "@tanstack/react-router";
import { tabLinks } from "@/features/shell/tab-links";

export type Tab = keyof ReturnType<typeof tabLinks> | "solve";

export interface Place {
	tab: Tab;
	type?: string;
	// The Statistics tab's grouping, which a switch of version or network keeps.
	group?: string;
}

// A read-only version has no History or Solve, so those land on its Overview.
export function placeLink(
	project: string,
	name: string,
	version: string | null,
	{ tab, type, group }: Place,
) {
	const links = tabLinks(project, name, version);
	if (tab === "statistics" && group !== undefined)
		return { ...links.statistics, search: { group } };
	if (tab === "components" && type !== undefined) {
		return version === null
			? linkOptions({
					to: "/projects/$project/networks/$name/components/$type",
					params: { project, name, type },
				})
			: linkOptions({
					to: "/projects/$project/networks/$name/versions/$version/components/$type",
					params: { project, name, version, type },
				});
	}
	if (tab === "solve") {
		return version === null
			? linkOptions({
					to: "/projects/$project/networks/$name/solve",
					params: { project, name },
				})
			: links.overview;
	}
	if (tab === "history" && version !== null) return links.overview;
	return links[tab];
}
