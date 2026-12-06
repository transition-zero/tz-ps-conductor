import { useLingui } from "@lingui/react/macro";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type {
	DerivedValue,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkDerivedValueResultsQueryKey,
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryKey,
	useWriteNetworkDerivedValues,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { useStaleReload } from "@/features/networks/use-stale-reload";
import { ifMatch, refusalOf } from "@/features/networks/utils";
import { toast } from "@/ui/toast";

// Resolves once the network and the custom statistic values are read again, so the card
// and the tab show the saved list as the panel or dialog closes, and rejects when either
// read fails.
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
	// An unversioned warehouse reads the values under one key, which a save leaves as it
	// was. A read of it still in flight with no data would be joined by the refetch and
	// answer the list before the save, so it is cancelled first.
	const values = [getGetNetworkDerivedValueResultsQueryKey(project, name)[0]];
	await queryClient.cancelQueries({ queryKey: values });
	await Promise.all([
		queryClient.invalidateQueries({ queryKey: values }, { throwOnError: true }),
		queryClient.invalidateQueries(
			{ queryKey: getGetNetworkQueryKey(project, name) },
			{ throwOnError: true },
		),
	]);
}

/**
 * Saves the whole custom statistic list as a new version, against the version the
 * network held when this mounted, so a background refetch cannot move the save to a
 * version the person has not seen. Only `reloadBase` moves it.
 */
export function useSaveCustomStatistics(network: Network) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const { project, name } = network;
	const [base, setBase] = useState(() => ({
		version: network.version_id ?? undefined,
		derived: network.derived_values ?? [],
		runId: network.results_run_id ?? undefined,
	}));
	const { refusal, refuse, reload, reloading } = useStaleReload(
		network,
		async () => undefined,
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
			await write.mutateAsync({
				project,
				name,
				data: {
					derived_values: derived,
					title: title.replace(/\s+/g, " ").trim(),
				},
			});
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
			runId: fresh.network.results_run_id ?? undefined,
		};
		setBase(next);
		return next;
	};

	return { base, refusal, reloading, reloadBase, save };
}
