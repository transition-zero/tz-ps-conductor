import { useQueryClient } from "@tanstack/react-query";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import { claimDraft, subscribeSaved } from "@/features/drafts/draft-lock";
import { draftKey } from "@/features/drafts/store";
import { invalidatePath } from "@/lib/query-client";

// For the network's layout: claims the draft's lock once the latest version is shown,
// and keeps it while the tab browses earlier ones; reads the network again when another
// tab saves a version of it.
export function useDraftLock(
	project: string,
	network: string,
	latest: boolean,
): void {
	const queryClient = useQueryClient();
	const key = draftKey(project, network);
	const [shown, setShown] = useState<string>();
	if (latest && shown !== key) setShown(key);
	const claiming = shown === key;
	useEffect(
		() => (claiming ? claimDraft(project, network) : undefined),
		[claiming, project, network],
	);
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
