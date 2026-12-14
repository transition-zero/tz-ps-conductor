import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useRef, useState } from "react";
import {
	type DialogRefusal,
	isGone,
	isRetired,
	refusalAfter,
} from "@/features/networks/utils";
import { problemOf } from "@/lib/errors";
import { invalidateUnder } from "@/lib/query-client";

// Reload reads the network, then what the dialog shows at the version it now holds,
// so the next write's If-Match names a version the person has seen. A network gone
// throws Not found from the next render, since a click handler cannot reach the router.
// `onGone` hears it before that render: an overlay mounted beside the page must say so
// there, since the page reads the same 404 and its own Not found can unmount the overlay
// first.
export function useStaleReload<T>(
	network: Network,
	readAt: (version: string | undefined) => Promise<T>,
	onGone?: () => void,
) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [refusal, setRefusal] = useState<DialogRefusal>();
	const [gone, setGone] = useState(false);
	const [reloading, setReloading] = useState(false);
	const running = useRef(false);
	if (gone) throw notFound();
	const { project, name } = network;

	const reload = async () => {
		if (running.current) return undefined;
		running.current = true;
		setReloading(true);
		try {
			return await readFresh();
		} finally {
			running.current = false;
			setReloading(false);
		}
	};

	const readFresh = async () => {
		let fresh: Network;
		let read: T;
		try {
			fresh = await queryClient.fetchQuery({
				...getGetNetworkQueryOptions(project, name),
				staleTime: 0,
			});
			void invalidateUnder(
				queryClient,
				getGetNetworkQueryKey(project, name)[0],
			);
			read = await readAt(fresh.version_id ?? undefined);
		} catch (error) {
			if (isRetired(error)) setRefusal({ stale: true });
			else if (isGone(error)) {
				onGone?.();
				setGone(true);
			} else
				setRefusal({
					stale: true,
					detail:
						problemOf(error)?.detail ??
						t`Could not read the network. Try again.`,
				});
			return undefined;
		}
		setRefusal(undefined);
		return { network: fresh, read };
	};

	return {
		refusal,
		setRefusal,
		refuse: (next: DialogRefusal | undefined) =>
			setRefusal((shown) => refusalAfter(shown, next)),
		reload,
		reloading,
	};
}
