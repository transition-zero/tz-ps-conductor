import { useMatches, useParams } from "@tanstack/react-router";
import type { Tab } from "@/features/shell/place-link";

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
		case "statistics":
			return { tab: "statistics" };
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
