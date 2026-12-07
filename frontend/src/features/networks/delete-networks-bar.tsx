import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import {
	getGetNetworkQueryKey,
	useDeleteNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type RefObject, useState } from "react";
import type { DataGridHandle } from "@/components/data-grid";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { holdNetwork } from "@/features/drafts/draft-lock";
import { forgetNetworkOnDelete } from "@/features/drafts/forget-on-delete";
import { DeleteNetworksDialog } from "@/features/networks/delete-networks-dialog";
import { track } from "@/features/product-tips/track";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { removeListItems, removePath } from "@/lib/query-client";
import { Trash2Icon } from "@/ui/icons";
import { toast } from "@/ui/toast";

type Named = Pick<NetworkSummary, "project" | "name">;
type Page = { items: Named[]; total?: number };

const sameNetwork = (a: Named) => (b: Named) =>
	a.project === b.project && a.name === b.name;

export function DeleteNetworksBar({
	ticked,
	shown,
	listPath,
	grid,
	searchBox,
	onRemovingChange,
}: {
	ticked: NetworkSummary[];
	shown: Named[];
	listPath: string;
	grid: RefObject<DataGridHandle | null>;
	searchBox: RefObject<HTMLInputElement | null>;
	onRemovingChange?: (chosen: NetworkSummary[] | undefined) => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const refresh = useRefreshLists();
	const [removing, setRemoving] = useState(false);
	const [confirming, setConfirming] = useState<{
		open: boolean;
		networks: NetworkSummary[];
		deleted?: boolean;
	}>({ open: false, networks: [] });
	if (confirming.open && ticked.length === 0)
		setConfirming((prev) => ({ ...prev, open: false }));
	const forget = (
		{ project, name }: { project: string; name: string },
		sentAt = Date.now(),
	) => {
		removePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
		queryClient.removeQueries({
			queryKey: getListRunsQueryKey({ project, network: name }),
		});
		// Before the lock goes: another tab may then make a network of this name.
		return forgetNetworkOnDelete(project, name, sentAt);
	};
	const deleteNetwork = useDeleteNetwork({
		mutation: {
			onMutate: () => Date.now(),
			onSuccess: (_, deleted, sentAt) => forget(deleted, sentAt),
			onError: (error, deleted, sentAt) => {
				if (isApiNotFound(error)) return forget(deleted, sentAt);
				const { name } = deleted;
				const detail = problemOf(error)?.detail;
				toast.add({
					title: detail
						? t`Could not delete ${name}: ${detail}`
						: t`Could not delete ${name}. Try again.`,
					type: "error",
				});
			},
		},
	});

	const markRemoving = (chosen: NetworkSummary[] | undefined) => {
		setRemoving(chosen !== undefined);
		onRemovingChange?.(chosen);
	};
	const remove = async (chosen: NetworkSummary[]) => {
		setConfirming({ open: false, networks: chosen, deleted: true });
		markRemoving(chosen);
		grid.current?.deselectAll();
		try {
			await queryClient.cancelQueries({ queryKey: [listPath] });
			const before = queryClient.getQueriesData<Page>({
				queryKey: [listPath],
			});
			removeListItems<Named>(queryClient, listPath, (item) =>
				chosen.some(sameNetwork(item)),
			);
			const optimistic = before.map(([key]) =>
				queryClient.getQueryData<Page>(key),
			);
			const left = new Map<string, "open" | "busy" | "other">();
			const settled = await Promise.allSettled(
				chosen.map(async ({ project, name }) => {
					const held = await holdNetwork(
						project,
						name,
						() =>
							deleteNetwork.mutateAsync({ project, name }).then(
								() => true,
								(error: unknown) => {
									if (!isApiNotFound(error)) throw error;
									return false;
								},
							),
						"deletes",
					);
					if (held.ran) return held.value;
					left.set(`${project}/${name}`, held.reason);
					throw new Error(held.why);
				}),
			);
			for (const reason of ["open", "busy", "other"] as const) {
				const names = chosen
					.filter(
						({ project, name }) => left.get(`${project}/${name}`) === reason,
					)
					.map(({ name }) => name);
				if (names.length === 0) continue;
				const list = names.join(", ");
				toast.add({
					title:
						reason === "open"
							? plural(names.length, {
									one: `${list} was left: another tab has it open.`,
									other: `${list} were left: other tabs have them open.`,
								})
							: reason === "busy"
								? plural(names.length, {
										one: `${list} was left: it is still being saved here. Try again.`,
										other: `${list} were left: they are still being saved here. Try again.`,
									})
								: plural(names.length, {
										one: `${list} was left. Try again.`,
										other: `${list} were left. Try again.`,
									}),
					type: "warning",
				});
			}
			const gone = chosen.filter((_, i) => settled[i]?.status === "fulfilled");
			const refused = chosen.filter(
				(_, i) => settled[i]?.status === "rejected",
			);
			for (const [i, [key, page]] of before.entries()) {
				const back =
					page?.items?.filter((item) => refused.some(sameNetwork(item))) ?? [];
				queryClient.setQueryData<Page>(key, (now) => {
					if (!now?.items) return now;
					if (now !== optimistic[i] && now.items.length !== now.total)
						return now;
					const missing = back.filter(
						(item) => !now.items.some(sameNetwork(item)),
					);
					if (missing.length === 0) return now;
					return {
						...now,
						items: [...now.items, ...missing],
						...(now.total !== undefined && {
							total: now.total + missing.length,
						}),
					};
				});
			}
			removeListItems<Named>(queryClient, listPath, (item) =>
				gone.some(sameNetwork(item)),
			);
			const deleted = gone.length;
			const sent = settled.filter(
				(result) => result.status === "fulfilled" && result.value,
			).length;
			if (sent > 0) track("networks_deleted", { count: sent });
			if (deleted > 0) {
				toast.add({
					title: t`Deleted ${plural(deleted, { one: "# network", other: "# networks" })}`,
					type: "success",
				});
			}
			await refresh();
		} finally {
			markRemoving(undefined);
		}
	};

	return (
		<>
			<SelectionBar
				count={ticked.length}
				onClear={() => grid.current?.deselectAll()}
			>
				<SelectionBarAction
					variant="destructive"
					disabled={removing}
					onClick={() => setConfirming({ open: true, networks: ticked })}
				>
					<Trash2Icon />
					{t`Delete…`}
				</SelectionBarAction>
			</SelectionBar>
			<DeleteNetworksDialog
				open={confirming.open}
				networks={confirming.networks}
				onOpenChange={(open) => setConfirming((prev) => ({ ...prev, open }))}
				onDelete={(chosen) => void remove(chosen)}
				finalFocus={() => {
					if (!confirming.deleted && ticked.length > 0) return true;
					const emptied =
						shown.length === 0 ||
						(confirming.deleted &&
							shown.every((network) =>
								confirming.networks.some(sameNetwork(network)),
							));
					(emptied ? searchBox.current : grid.current)?.focus();
					return false;
				}}
			/>
		</>
	);
}
