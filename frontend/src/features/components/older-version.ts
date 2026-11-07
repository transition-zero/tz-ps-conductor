import { useQuery } from "@tanstack/react-query";
import { useMatch } from "@tanstack/react-router";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";

// Storage that keeps one version has no older one to open, so the request is ignored.
export function olderVersion(
	version: string | undefined,
	latest: string | null | undefined,
	isHistoryKept: boolean,
): string | undefined {
	return isHistoryKept && version !== undefined && version !== latest
		? version
		: undefined;
}

// The older version the components page shows for this network, for a link to another
// type to carry so that it stays on that version. Another network shows none.
export function useShownOlderVersion(
	project: string,
	network: string,
	latest: string | null | undefined,
) {
	const match = useMatch({
		from: "/_shell/projects/$project/networks/$name/components/$type",
		shouldThrow: false,
	});
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	const isShown =
		match?.params.project === project && match.params.name === network;
	return olderVersion(
		isShown ? match.search.version : undefined,
		latest,
		isHistoryKept,
	);
}

export const versionSearch = (version: string | undefined) =>
	version === undefined ? undefined : { version };
