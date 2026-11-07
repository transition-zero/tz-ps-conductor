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

// The older version the components page shows, for a link to another type to carry so
// that it stays on that version.
export function useShownOlderVersion(latest: string | null | undefined) {
	const match = useMatch({
		from: "/_shell/projects/$project/networks/$name/components/$type",
		shouldThrow: false,
	});
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	return olderVersion(match?.search.version, latest, isHistoryKept);
}

export const versionSearch = (version: string | undefined) =>
	version === undefined ? undefined : { version };
