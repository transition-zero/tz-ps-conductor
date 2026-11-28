import { useQueryClient } from "@tanstack/react-query";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect } from "react";
import { claimDraft, subscribeSaved } from "@/features/drafts/draft-lock";
import { invalidatePath } from "@/lib/query-client";

// For the network's layout: claims the draft's lock while the network is open, and reads
// the network again when another tab saves a version of it.
export function useDraftLock(project: string, network: string): void {
	const queryClient = useQueryClient();
	useEffect(() => claimDraft(project, network), [project, network]);
	useEffect(
		() =>
			subscribeSaved(project, network, () => {
				void invalidatePath(
					queryClient,
					getGetNetworkQueryKey(project, network)[0],
				);
				void invalidatePath(queryClient, getListAllNetworksQueryKey()[0]);
			}),
		[queryClient, project, network],
	);
}
