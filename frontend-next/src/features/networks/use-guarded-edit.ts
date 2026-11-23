import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	updateNetwork,
	useUpdateNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useRef, useState } from "react";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { invalidateUnder } from "@/lib/query-client";

export type Refusal = { message: string; stale?: boolean };

// A save sends If-Match for the version its editor opened at, or the one Reload read
// since, so a draft never overwrites a change the person has not seen.
export function useGuardedEdit(network: Network) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const from = useRef<string | null>(null);
	// Bumped when an edit closes, so a Reload started in it cannot reach the next one.
	const edit = useRef(0);
	const [refusal, setRefusal] = useState<Refusal>();
	const [reloaded, setReloaded] = useState<Network>();
	const update = useUpdateNetwork({
		mutation: {
			mutationFn: ({ project, name, data }) =>
				updateNetwork(project, name, data, {
					headers: from.current ? { "If-Match": `"${from.current}"` } : {},
				}),
		},
	});
	const { project, name } = network;

	return {
		refusal,
		reloaded,
		saving: update.isPending,
		dismiss: () => setRefusal(undefined),
		begin: () => {
			from.current ??= network.version_id ?? null;
		},
		// Another field's save made `saved`, which an open edit here has now seen.
		follow: (saved: Network) => {
			if (from.current !== null) from.current = saved.version_id ?? null;
		},
		end: () => {
			edit.current += 1;
			from.current = null;
			setRefusal(undefined);
			setReloaded(undefined);
		},
		save: async (
			data: { name?: string; description?: string },
			refuse: (error: unknown) => Refusal,
		) => {
			setRefusal(undefined);
			try {
				const saved = await update.mutateAsync({ project, name, data });
				edit.current += 1;
				from.current = null;
				setReloaded(undefined);
				return saved;
			} catch (error) {
				setRefusal(refuse(error));
				throw error;
			}
		},
		// A 404 needs nothing here: the page's own read of the network draws Not found.
		reload: async () => {
			const started = edit.current;
			let fresh: Network;
			try {
				fresh = await queryClient.fetchQuery({
					...getGetNetworkQueryOptions(project, name),
					staleTime: 0,
				});
			} catch (error) {
				if (edit.current !== started) return false;
				if (!isApiNotFound(error))
					setRefusal({
						stale: true,
						message:
							problemOf(error)?.detail ??
							t`Could not read the network. Try again.`,
					});
				return false;
			}
			void invalidateUnder(
				queryClient,
				getGetNetworkQueryKey(project, name)[0],
			);
			if (edit.current !== started) return false;
			from.current = fresh.version_id ?? null;
			setRefusal(undefined);
			setReloaded(fresh);
			return true;
		},
	};
}
