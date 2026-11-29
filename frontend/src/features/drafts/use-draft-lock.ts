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
	useEffect(
		() =>
			subscribeRenamed(project, network, async (first) => {
				// Renames heard while the follow reads, each name to the last name it was
				// renamed to, so a name renamed again meanwhile, even one renamed back to,
				// is not landed on.
				const heard = new Map<string, string>();
				const watched = new Set<string>();
				const stops: (() => void)[] = [];
				const watch = (name: string) => {
					if (watched.has(name)) return;
					watched.add(name);
					stops.push(
						subscribeRenamed(project, name, (next) => {
							heard.set(name, next);
							watch(next);
						}),
					);
				};
				const latest = () => {
					const passed = new Set<string>();
					let name = first;
					for (;;) {
						const next = heard.get(name);
						if (next === undefined || passed.has(name)) return name;
						passed.add(name);
						name = next;
					}
				};
				watch(first);
				let to = first;
				try {
					for (;;) {
						to = latest();
						await queryClient
							.fetchQuery({
								...getGetNetworkQueryOptions(project, to),
								staleTime: 0,
							})
							.catch(() => undefined);
						if (latest() === to) break;
					}
				} finally {
					for (const stop of stops) stop();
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
				for (const name of [network, ...heard.keys()]) {
					if (name === to) continue;
					removePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
					queryClient.removeQueries({
						queryKey: getListRunsQueryKey({ project, network: name }),
					});
				}
			}),
		[queryClient, project, network],
	);
}
