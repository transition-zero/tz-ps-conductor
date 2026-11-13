import { useLingui } from "@lingui/react/macro";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import {
	getListAllNetworksQueryKey,
	getUpdateNetworkMutationKey,
	useDeleteNetwork,
	useUpdateNetwork,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	getListProjectsQueryKey,
	getUpdateProjectMutationKey,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { getListRunsQueryKey } from "@tz-ps-composer/sdk/generated/runs/runs";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { RenameDialog } from "@/components/rename-dialog";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { problemOf } from "@/lib/errors";
import { invalidatePath, setListItems } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { CopyIcon, EllipsisIcon, PencilIcon, Trash2Icon } from "@/ui/icons";
import { toast } from "@/ui/toast";

export function NetworkMenu({ network }: { network: NetworkSummary }) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [sheet, setSheet] = useState<"rename" | "delete">();
	const deleteNetwork = useDeleteNetwork();
	const { project, name } = network;
	const renaming =
		useIsMutating({
			predicate: ({ options: { mutationKey: [key] = [] } }) =>
				key === getUpdateNetworkMutationKey()[0] ||
				key === getUpdateProjectMutationKey()[0],
		}) > 0;

	const refresh = () =>
		Promise.all(
			[
				getListProjectsQueryKey()[0],
				getListAllNetworksQueryKey()[0],
				getListRunsQueryKey()[0],
			].map((path) => invalidatePath(queryClient, path)),
		);

	const updateNetwork = useUpdateNetwork({
		mutation: {
			onMutate: ({ project, name, data: { name: to = name } }) =>
				setListItems<NetworkSummary>(
					queryClient,
					getListAllNetworksQueryKey(),
					(item) =>
						item.project === project && item.name === name
							? { ...item, name: to }
							: item,
				),
			onError: (error, _variables, restore) => {
				restore?.();
				toast.add({
					title:
						problemOf(error)?.detail ??
						t`Could not rename the network. Try again.`,
					type: "error",
				});
			},
			onSuccess: (_network, { data: { name: to } }) =>
				toast.add({ title: t`Renamed to ${to}`, type: "success" }),
			onSettled: refresh,
		},
	});

	const rename = (to: string) =>
		updateNetwork.mutate({ project, name, data: { name: to } });

	const remove = async () => {
		try {
			await deleteNetwork.mutateAsync({ project, name });
		} catch (error) {
			return (
				problemOf(error)?.detail ?? t`Could not delete the network. Try again.`
			);
		}
		toast.add({ title: t`Deleted ${name}`, type: "success" });
		void refresh();
	};

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					disabled={renaming}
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
				<DropdownMenuContent align="end" className="w-48">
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
