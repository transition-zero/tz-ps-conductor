import { useMatches, useParams, useSearch } from "@tanstack/react-router";
import type { Place } from "@/features/shell/place-link";

export function useCurrentPlace(): Place {
	const routeId = useMatches({ select: (matches) => matches.at(-1)?.routeId });
	const { type } = useParams({ strict: false });
	const group = useSearch({
		strict: false,
		select: (search) => search.group,
	});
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
			return { tab: "statistics", group };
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
