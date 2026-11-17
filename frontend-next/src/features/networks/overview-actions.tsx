import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Network } from "@tz-ps-composer/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	useDeleteNetwork,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { removePath } from "@/lib/query-client";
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
}: {
	network: Network;
	onRename: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const refreshLists = useRefreshLists();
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
			removePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
			void refreshLists();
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
					<DropdownMenuItem
						variant="destructive"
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
