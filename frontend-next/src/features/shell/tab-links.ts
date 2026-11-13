import { linkOptions, useMatches, useParams } from "@tanstack/react-router";

export function tabLinks(
	project: string,
	name: string,
	version: string | null,
) {
	const params = { project, name };
	const exact = { activeOptions: { exact: true } };
	const history = linkOptions({
		to: "/projects/$project/networks/$name/versions",
		params,
		...exact,
	});
	if (version === null) {
		return {
			overview: linkOptions({
				to: "/projects/$project/networks/$name",
				params,
				...exact,
			}),
			map: linkOptions({ to: "/projects/$project/networks/$name/map", params }),
			components: linkOptions({
				to: "/projects/$project/networks/$name/components",
				params,
			}),
			visualisation: linkOptions({
				to: "/projects/$project/networks/$name/visualisation",
				params,
			}),
			history,
		};
	}
	const at = { ...params, version };
	return {
		overview: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version",
			params: at,
			...exact,
		}),
		map: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/map",
			params: at,
		}),
		components: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/components",
			params: at,
		}),
		visualisation: linkOptions({
			to: "/projects/$project/networks/$name/versions/$version/visualisation",
			params: at,
		}),
		history,
	};
}

type Tab = keyof ReturnType<typeof tabLinks> | "solve";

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

// A read-only version has no History or Solve, so those land on its Overview.
export function placeLink(
	project: string,
	name: string,
	version: string | null,
	{ tab, type }: { tab: Tab; type?: string },
) {
	const links = tabLinks(project, name, version);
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
