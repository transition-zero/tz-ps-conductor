import { useQueryClient } from "@tanstack/react-query";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useEffect, useEffectEvent, useState } from "react";
import {
	claimDraft,
	subscribeRenamed,
	subscribeSaved,
} from "@/features/drafts/draft-lock";
import { draftKey } from "@/features/drafts/store";
import { NETWORK_OVERVIEW, useFollowRename } from "@/lib/follow-rename";
import { invalidatePath, removePath } from "@/lib/query-client";

// For the network's layout: claims the draft's lock once the latest version is shown,
// and keeps it while the tab browses earlier ones; reads the network again when another
// tab saves a version of it, and follows a rename made in another tab.
export function useDraftLock(
	project: string,
	network: string,
	latest: boolean,
): void {
	const queryClient = useQueryClient();
	const follow = useEffectEvent(useFollowRename());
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
	useEffect(() => {
		let ended = false;
		const following = new Set<() => void>();
		const unsubscribe = subscribeRenamed(project, network, async (first) => {
			// The names renamed away from while the follow reads. The network is at the
			// newest rename's new name: following renames name by name loops on one
			// renamed back to.
			const heard = new Set<string>();
			let newest = first;
			let renames = 0;
			const watched = new Set<string>();
			const stops: (() => void)[] = [];
			const watch = (name: string) => {
				if (watched.has(name)) return;
				watched.add(name);
				stops.push(
					subscribeRenamed(project, name, (next) => {
						heard.add(name);
						newest = next;
						renames += 1;
						watch(next);
					}),
				);
			};
			const latest = () => newest;
			const stopAll = () => {
				for (const stop of stops.splice(0)) stop();
			};
			following.add(stopAll);
			watch(first);
			let to = first;
			try {
				for (;;) {
					to = latest();
					const seen = renames;
					await queryClient
						.fetchQuery({
							...getGetNetworkQueryOptions(project, to),
							staleTime: 0,
						})
						.catch(() => undefined);
					if (ended || renames === seen) break;
				}
			} finally {
				stopAll();
				following.delete(stopAll);
			}
			for (const queryKey of [
				getListAllNetworksQueryKey(),
				getListNetworksQueryKey(project),
				getListRunsQueryKey({ project, network: to }),
			])
				void queryClient.invalidateQueries({ queryKey });
			await follow(
				{ to: NETWORK_OVERVIEW, params: { project, name: network } },
				{ to: NETWORK_OVERVIEW, params: { project, name: to } },
			);
			for (const name of [network, ...heard]) {
				if (name === to) continue;
				removePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
				queryClient.removeQueries({
					queryKey: getListRunsQueryKey({ project, network: name }),
				});
			}
		});
		return () => {
			ended = true;
			unsubscribe();
			for (const stop of following) stop();
		};
	}, [queryClient, project, network]);
}
