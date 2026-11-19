import { linkOptions } from "@tanstack/react-router";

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
		activeOptions: { exact: true, includeSearch: false },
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

export function componentTypeLink(
	project: string,
	name: string,
	version: string | null,
	type: string,
	only?: string,
) {
	const search = only === undefined ? {} : { only };
	return version === null
		? linkOptions({
				to: "/projects/$project/networks/$name/components/$type",
				params: { project, name, type },
				search,
			})
		: linkOptions({
				to: "/projects/$project/networks/$name/versions/$version/components/$type",
				params: { project, name, version, type },
				search,
			});
}

// `?only=` narrows a type's table to one component. The router parses `?only=7` as a number.
export function readComponentTypeSearch(search: Record<string, unknown>): {
	only?: string;
} {
	const { only } = search;
	return typeof only === "string" || typeof only === "number"
		? { only: String(only) }
		: {};
}
