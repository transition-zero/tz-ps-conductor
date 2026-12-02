import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useRef } from "react";
import {
	isMcpServed,
	pollListsWhileMcpServed,
} from "@/features/projects/list-poll";
import { invalidateUnder, lastInvalidatedUnder } from "@/lib/query-client";

/**
 * While an MCP client can edit the network, reads its version on the list poll, and when
 * it moves, reads again what the open tab shows. An open draft stays on its version; the
 * stale-draft band offers to re-apply it on the new one. Off without MCP, so a dialog that
 * reads at the version its own write left is never read under.
 */
export function useFollowNetwork(
	project: string,
	name: string,
	enabled: boolean,
) {
	const queryClient = useQueryClient();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const served = isMcpServed(capabilities);
	const versionId = useQuery({
		...getGetNetworkQueryOptions(project, name),
		enabled,
		refetchInterval: pollListsWhileMcpServed(capabilities),
	}).data?.version_id;
	// Keyed by network, so arriving at another network is not read as a new version.
	const seen = useRef<{ network: string; version: string; at: number }>(
		undefined,
	);
	useEffect(() => {
		if (!enabled || versionId == null) return;
		const network = JSON.stringify([project, name]);
		const path = getGetNetworkQueryKey(project, name)[0];
		const before = seen.current;
		seen.current = { network, version: versionId, at: Date.now() };
		if (!served || before?.network !== network || before.version === versionId)
			return;
		// A move the UI made itself, such as a save or a Reload, already read again
		// everything under the network.
		if ((lastInvalidatedUnder(queryClient, path) ?? -1) >= before.at) return;
		void invalidateUnder(queryClient, path);
	}, [enabled, served, versionId, project, name, queryClient]);
}
