import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	useDeleteNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { invalidatePath, removePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuShortcut,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CopyIcon,
	EllipsisIcon,
	FolderInputIcon,
	PencilIcon,
	Trash2Icon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

export function OverviewActions({
	network,
	onRename,
	renaming,
}: {
	network: Network;
	onRename: () => void;
	renaming: boolean;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const deleteNetwork = useDeleteNetwork();
	const [deleting, setDeleting] = useState(false);
	const { project, name } = network;

	const remove = async () => {
		await navigate({ to: "/" });
		try {
			await deleteNetwork.mutateAsync({ project, name });
			toast.add({ title: t`Deleted ${name}`, type: "success" });
		} catch (error) {
			if (isApiNotFound(error))
				toast.add({ title: t`Deleted ${name}`, type: "success" });
			else
				toast.add({
					title: t`Could not delete ${name}`,
					description: problemOf(error)?.detail,
					type: "error",
				});
		} finally {
			const networkPath = getGetNetworkQueryKey(project, name)[0];
			removePath(queryClient, networkPath);
			void invalidatePath(queryClient, networkPath);
			for (const queryKey of [
				getListAllNetworksQueryKey(),
				getListNetworksQueryKey(project),
			])
				void queryClient.invalidateQueries({ queryKey });
		}
		return undefined;
	};

	return (
		<div className="flex shrink-0 items-center gap-2">
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							variant="ghost"
							size="icon-lg"
							aria-label={t`More network actions`}
						/>
					}
				>
					<EllipsisIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-64">
					<DropdownMenuItem onClick={onRename}>
						<PencilIcon />
						{t`Rename…`}
					</DropdownMenuItem>
					<DropdownMenuItem disabled>
						<FolderInputIcon />
						{t`Move to project…`}
						<DropdownMenuShortcut className="tracking-normal">
							{t`Coming soon`}
						</DropdownMenuShortcut>
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					{/* The delete names the network as it is now: a rename landing first
					    would make it a 404, which reads as already deleted. */}
					<DropdownMenuItem
						variant="destructive"
						disabled={renaming}
						onClick={() => setDeleting(true)}
					>
						<Trash2Icon />
						{t`Delete…`}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Button
				variant="outline"
				size="lg"
				className="bg-card"
				onClick={() => useMakeCopy.getState().open({ project, name })}
			>
				<CopyIcon />
				{t`Make a copy`}
			</Button>
			<ConfirmDeleteDialog
				open={deleting}
				onOpenChange={setDeleting}
				kind="network"
				name={name}
				onDelete={remove}
			/>
		</div>
	);
}
