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

// Types `?only=` for the links the app writes. The value itself is read with
// readComponentTypeOnly, which keeps what the parsed search loses.
export function readComponentTypeSearch(search: Record<string, unknown>): {
	only?: string;
} {
	return typeof search.only === "string" ? { only: search.only } : {};
}

// `?only=` narrows a type's table to one component. The router's parsed search turns a
// typed `?only=1e3` into 1000 and `?only=true` into a boolean, so read the name from the
// raw query, `router.history.location.search`; a link the app writes quotes such a name
// as JSON.
export function readComponentTypeOnly(searchStr: string): string | undefined {
	const raw = new URLSearchParams(searchStr).get("only");
	if (raw === null) return undefined;
	return (raw.startsWith('"') ? jsonString(raw) : undefined) ?? raw;
}

function jsonString(text: string): string | undefined {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "string" ? value : undefined;
	} catch {
		return undefined;
	}
}
