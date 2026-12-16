import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import {
	getGetNetworkQueryKey,
	getListNetworksQueryKey,
	useDeleteNetwork,
	useUpdateNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import {
	holdNetwork,
	reserveDraft,
	unreserved,
} from "@/features/drafts/draft-lock";
import { forgetNetworkOnDelete } from "@/features/drafts/forget-on-delete";
import { moveDraftOnRename } from "@/features/drafts/move-on-rename";
import { holdUnload } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { RenameDialog } from "@/features/forms/rename-dialog";
import { ExportMenuItems } from "@/features/networks/export-menu-items";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { renameInLists } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { removePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CopyIcon,
	EllipsisIcon,
	InfoIcon,
	PencilIcon,
	Trash2Icon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

function RowExportItems({
	project,
	name,
	framework,
}: Pick<NetworkSummary, "project" | "name" | "framework">) {
	const drafted = changeCount(useDraftRecord(project, name)) > 0;
	return (
		<ExportMenuItems
			project={project}
			name={name}
			framework={framework}
			drafted={drafted}
		/>
	);
}

export function NetworkMenu({
	network,
	onQuickLook,
}: {
	network: NetworkSummary;
	onQuickLook?: () => void;
}) {
	const { t } = useLingui();
	const [sheet, setSheet] = useState<"rename" | "delete">();
	const updateNetwork = useUpdateNetwork();
	const queryClient = useQueryClient();
	const deleteNetwork = useDeleteNetwork();
	const refresh = useRefreshLists();
	const { project, name } = network;

	const refreshWithProjectNetworks = () => {
		void queryClient.invalidateQueries({
			queryKey: getListNetworksQueryKey(project),
		});
		void refresh();
	};

	const rename = async (to: string) => {
		const held = await holdNetwork(project, name, () => renameNow(to), "moves");
		return held.ran ? held.value : held.why;
	};

	const renameNow = async (to: string) => {
		const reservation = await reserveDraft(project, name, to);
		if (reservation === "taken")
			return t`Another tab has a network named ${to} open, so this one was not renamed.`;
		if (reservation === "refused")
			return t`This browser could not reserve the name ${to}, so the network was not renamed. Try again.`;
		return holdUnload(
			(async () => {
				let renamed: string;
				let version: string | undefined;
				try {
					const saved = await updateNetwork.mutateAsync({
						project,
						name,
						data: { name: to },
					});
					renamed = saved.name;
					version = saved.version_id ?? undefined;
					track("network_renamed");
				} catch (error) {
					reservation.cancel();
					refreshWithProjectNetworks();
					return (
						problemOf(error)?.detail ??
						t`Could not rename the network. Try again.`
					);
				}
				if (renamed !== to) reservation.cancel();
				await moveDraftOnRename(
					project,
					name,
					renamed,
					renamed === to ? reservation : unreserved,
					version,
				);
				await renameInLists(queryClient, { project, from: name, to: renamed });
				removePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
				queryClient.removeQueries({
					queryKey: getListRunsQueryKey({ project, network: name }),
				});
				toast.add({ title: t`Renamed to ${to}`, type: "success" });
				refreshWithProjectNetworks();
				return undefined;
			})(),
		);
	};

	const remove = async () => {
		const held = await holdNetwork(project, name, () => removeNow(), "deletes");
		return held.ran ? held.value : held.why;
	};

	const removeNow = async () => {
		const sentAt = Date.now();
		try {
			await deleteNetwork.mutateAsync({ project, name });
			track("networks_deleted", { count: 1 });
		} catch (error) {
			if (!isApiNotFound(error)) {
				void refresh();
				return (
					problemOf(error)?.detail ??
					t`Could not delete the network. Try again.`
				);
			}
		}
		toast.add({ title: t`Deleted ${name}`, type: "success" });
		removePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
		queryClient.removeQueries({
			queryKey: getListRunsQueryKey({ project, network: name }),
		});
		void refresh();
		// Before the lock goes: another tab may then make a network of this name.
		await forgetNetworkOnDelete(project, name, sentAt);
	};

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={t`Actions for ${name}`}
						/>
					}
				>
					<EllipsisIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-auto min-w-55">
					{onQuickLook && (
						<DropdownMenuItem onClick={onQuickLook}>
							<InfoIcon />
							{t`Quick look`}
						</DropdownMenuItem>
					)}
					<DropdownMenuItem onClick={() => setSheet("rename")}>
						<PencilIcon />
						{t`Rename…`}
					</DropdownMenuItem>
					<DropdownMenuItem
						onClick={() => useMakeCopy.getState().open({ project, name })}
					>
						<CopyIcon />
						{t`Make a copy…`}
					</DropdownMenuItem>
					<RowExportItems
						project={project}
						name={name}
						framework={network.framework}
					/>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						variant="destructive"
						onClick={() => setSheet("delete")}
					>
						<Trash2Icon />
						{t`Delete…`}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<RenameDialog
				open={sheet === "rename"}
				onOpenChange={() => setSheet(undefined)}
				kind="network"
				name={name}
				onRename={rename}
			/>
			<ConfirmDeleteDialog
				open={sheet === "delete"}
				onOpenChange={() => setSheet(undefined)}
				kind="network"
				name={name}
				onDelete={remove}
			/>
		</>
	);
}
