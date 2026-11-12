import { useMatches, useParams } from "@tanstack/react-router";
import type { Tab } from "./tab-links";

// The tab, and the component type under Components, that the page shows, so a menu that
// moves to another network or version can land on the same one.
export function useCurrentPlace(): { tab: Tab; type?: string } {
	const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
	const { type } = useParams({ strict: false });
	const tail = (routeId?.split("/$name/")[1] ?? "").replace(
		/^versions\/\$version\/?/,
		"",
	);
	switch (tail.split("/")[0]) {
		case "map":
			return { tab: "map" };
		case "components":
			return { tab: "components", type };
		case "visualisation":
			return { tab: "visualisation" };
		case "versions":
			return { tab: "history" };
		case "solve":
			return { tab: "solve" };
		default:
			return { tab: "overview" };
	}
}
