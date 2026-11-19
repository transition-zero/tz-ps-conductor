import { linkOptions } from "@tanstack/react-router";

export function changesLink(
	project: string,
	name: string,
	pair: { from: string; to: string },
) {
	return linkOptions({
		to: "/projects/$project/networks/$name/versions",
		params: { project, name },
		search: pair,
		state: { canGoBack: true },
	});
}
