import { t } from "@lingui/core/macro";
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
	markPresent,
	renewDraftClaim,
	savedWhileRead,
	subscribeRenamed,
	subscribeSaved,
} from "@/features/drafts/draft-lock";
import { draftKey, rereadDraft } from "@/features/drafts/store";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { NETWORK_OVERVIEW, useFollowRename } from "@/lib/follow-rename";
import { invalidatePath, removePath } from "@/lib/query-client";
import { toast } from "@/ui/toast";

// For the network's layout: marks the network open in this tab, claims the draft's
// lock once the latest version is shown, and keeps it while the tab browses earlier
// ones; reads the network again when another tab saves a version of it, and follows a
// rename made in another tab. Returns whether the layout's pages may mount: on the
// latest version, only once the lock is asked for or already held, as a rename's is,
// since a write before then would be refused rather than wait for the answer.
export function useDraftLock(
	project: string,
	network: string,
	latest: boolean,
): boolean {
	const queryClient = useQueryClient();
	const follow = useEffectEvent(useFollowRename());
	const key = draftKey(project, network);
	const [visit, setVisit] = useState({ key, shown: latest });
	if (visit.key !== key || (latest && !visit.shown))
		setVisit({ key, shown: latest });
	const claiming = visit.key === key && visit.shown;
	useEffect(() => markPresent(project, network), [project, network]);
	const [claimed, setClaimed] = useState<string>();
	const held = useDraftAccessOf({ project, name: network }) !== undefined;
	useEffect(() => {
		if (!claiming) return;
		const unclaim = claimDraft(project, network);
		setClaimed(draftKey(project, network));
		return () => {
			unclaim();
			setClaimed(undefined);
		};
	}, [claiming, project, network]);
	useEffect(() => {
		const id = `conductor.drafts.unread/${draftKey(project, network)}`;
		let left = false;
		const reread = async () => {
			// The writer cleared the saved draft before it said so: a version read first
			// would show the old draft as stale, so a draft that cannot be read leaves
			// the version unread.
			const read = await rereadDraft(project, network);
			if (left) return;
			if (!read) {
				toast.add({
					id,
					title: t`Could not read your draft.`,
					type: "error",
					timeout: 0,
					actionProps: {
						children: t`Reload`,
						onClick: () => {
							toast.close(id);
							void reread();
						},
					},
				});
				return;
			}
			toast.close(id);
			void invalidatePath(
				queryClient,
				getGetNetworkQueryKey(project, network)[0],
			);
			void invalidatePath(queryClient, getListAllNetworksQueryKey()[0]);
		};
		const unsubscribe = subscribeSaved(project, network, reread);
		if (savedWhileRead(project, network)) void reread();
		return () => {
			left = true;
			unsubscribe();
			toast.close(id);
		};
	}, [queryClient, project, network]);
	useEffect(() => {
		let ended = false;
		// One follow at a time: while it runs, its own watchers hear a rename back to this
		// name and away again, and any other rename of the name is of another network.
		let busy = false;
		const following = new Set<() => void>();
		const unsubscribe = subscribeRenamed(project, network, async (first) => {
			if (busy) return;
			busy = true;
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
						// Another network, made since under a name this one has left.
						if (newest !== name) return;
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
			// Renamed back to the name this tab is on, so no new page claims it.
			if (to === network) busy = false;
			if (to === network && !ended) renewDraftClaim(project, network);
			// Each list reads again here: this follow waits through a chain of renames, and
			// a write by name can rename a row that now holds a different network.
			for (const queryKey of [
				getListAllNetworksQueryKey(),
				getListNetworksQueryKey(project),
			])
				void queryClient.invalidateQueries({ queryKey });
			// Every run names its network, so a listing of one network is not enough.
			void invalidatePath(queryClient, getListRunsQueryKey()[0]);
			// A later visit to the old name is not this follow's to move.
			if (ended) return;
			await follow(
				{ to: NETWORK_OVERVIEW, params: { project, name: network } },
				{ to: NETWORK_OVERVIEW, params: { project, name: to } },
			);
			busy = false;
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
	return !latest || claimed === key || held;
}
