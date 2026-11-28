import { useQueryClient } from "@tanstack/react-query";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useRef, useState } from "react";
import {
	claimDraft,
	subscribeRenamed,
	subscribeSaved,
} from "@/features/drafts/draft-lock";
import { draftKey } from "@/features/drafts/store";
import { useFollowRename } from "@/lib/follow-rename";
import { invalidatePath } from "@/lib/query-client";

const OVERVIEW = "/projects/$project/networks/$name" as const;

// For the network's layout: claims the draft's lock once the latest version is shown,
// and keeps it while the tab browses earlier ones; reads the network again when another
// tab saves a version of it, and follows a rename made in another tab.
export function useDraftLock(
	project: string,
	network: string,
	latest: boolean,
): void {
	const queryClient = useQueryClient();
	const followRename = useFollowRename();
	const follow = useRef(followRename);
	follow.current = followRename;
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
	useEffect(
		() =>
			subscribeRenamed(project, network, (to) => {
				void follow.current(
					{ to: OVERVIEW, params: { project, name: network } },
					{ to: OVERVIEW, params: { project, name: to } },
				);
			}),
		[project, network],
	);
}
