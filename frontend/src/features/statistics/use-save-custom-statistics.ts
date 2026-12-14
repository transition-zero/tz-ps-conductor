import { useLingui } from "@lingui/react/macro";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type {
	DerivedValue,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsQueryKey,
	getGetNetworkQueryOptions,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	useWriteNetworkDerivedValues,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { announceSaved, holdNetwork } from "@/features/drafts/draft-lock";
import { useStaleReload } from "@/features/networks/use-stale-reload";
import { ifMatch, refusalOf } from "@/features/networks/utils";
import {
	derivedValuesQueryOptions,
	isNotSolved,
} from "@/features/statistics/derived-values";
import { toast } from "@/ui/toast";

// Resolves once the network and the values of the version it now holds are read again,
// so the card and the tab show the saved list as the panel or dialog closes, and rejects
// when either read fails. The values wait on the network read: a warehouse that keeps one
// version names a new one for each write and refuses a read of the one it replaced.
async function refresh(
	queryClient: QueryClient,
	project: string,
	name: string,
) {
	for (const queryKey of [
		getListNetworkVersionsQueryKey(project, name),
		getListAllNetworksQueryKey(),
		getListNetworksQueryKey(project),
	])
		void queryClient.invalidateQueries({ queryKey });
	// A values read still in flight with no data would be joined by the read below and
	// answer the list before the save, so it is cancelled first.
	const values = [getGetNetworkDerivedValueResultsQueryKey(project, name)[0]];
	await queryClient.cancelQueries({ queryKey: values });
	void queryClient.invalidateQueries({ queryKey: values, refetchType: "none" });
	const network = await queryClient.fetchQuery({
		...getGetNetworkQueryOptions(project, name),
		staleTime: 0,
	});
	// A version holding no results refuses the read; its own component says so.
	if ((network.derived_values ?? []).length > 0)
		await queryClient
			.fetchQuery({
				...derivedValuesQueryOptions(
					project,
					name,
					network.version_id,
					network.results_run_id ?? undefined,
					{ computing: false, probeFailed: false },
				),
				staleTime: 0,
			})
			.catch((error: unknown) => {
				if (!isNotSolved(error)) throw error;
			});
}

/**
 * Saves the whole custom statistic list as a new version, against the version the
 * network held when this mounted, so a background refetch cannot move the save to a
 * version the person has not seen. Only `reloadBase` moves it.
 */
export function useSaveCustomStatistics(network: Network, onGone?: () => void) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const { project, name } = network;
	const [base, setBase] = useState(() => ({
		version: network.version_id ?? undefined,
		derived: network.derived_values ?? [],
		hasResults: network.status === "succeeded",
		runId: network.results_run_id ?? undefined,
	}));
	const { refusal, refuse, reload, reloading } = useStaleReload(
		network,
		async () => undefined,
		onGone,
	);
	const write = useWriteNetworkDerivedValues({
		request: { headers: ifMatch(base.version) },
	});

	// The save has landed, so a page that cannot be read again is said, not refused.
	const refreshOrSay = async (): Promise<boolean> => {
		try {
			await refresh(queryClient, project, name);
			return true;
		} catch {
			const id: string = toast.add({
				title: t`Saved the custom statistic, but couldn't refresh the page.`,
				type: "error",
				actionProps: {
					children: t`Reload`,
					onClick: () => {
						toast.close(id);
						void refreshOrSay();
					},
				},
			});
			return false;
		}
	};

	/** True once the write has landed, whether or not the page could be read again. */
	const save = async (
		derived: DerivedValue[],
		title: string,
		saved: string,
	) => {
		refuse(undefined);
		try {
			const landed = await holdNetwork(project, name, async () => {
				await write.mutateAsync({
					project,
					name,
					data: {
						derived_values: derived,
						title: title.replace(/\s+/g, " ").trim(),
					},
				});
				announceSaved(project, name);
			});
			if (!landed.ran) {
				refuse({ stale: false, detail: landed.why });
				return false;
			}
		} catch (error) {
			refuse(
				refusalOf(error, t`Could not save the custom statistic. Try again.`),
			);
			return false;
		}
		if (await refreshOrSay()) toast.add({ title: saved, type: "success" });
		return true;
	};

	const reloadBase = async () => {
		const fresh = await reload();
		if (fresh === undefined) return undefined;
		const next = {
			version: fresh.network.version_id ?? undefined,
			derived: fresh.network.derived_values ?? [],
			hasResults: fresh.network.status === "succeeded",
			runId: fresh.network.results_run_id ?? undefined,
		};
		setBase(next);
		return next;
	};

	return { base, refusal, reloading, reloadBase, save };
}
