import { useLingui } from "@lingui/react/macro";
import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import type { NetworkUpdate } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getUpdateNetworkMutationKey,
	useDeleteNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { useRenameNetwork } from "@/features/networks/use-rename-network";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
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
	DownloadIcon,
	EllipsisIcon,
	FolderInputIcon,
	PencilIcon,
	Trash2Icon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

export function NetworkMenu() {
	const { t } = useLingui();
	const { project = "", name = "" } = useParams({ strict: false });
	const readOnly = useReadOnlyVersion();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const deleteNetwork = useDeleteNetwork();
	const [deleting, setDeleting] = useState(false);
	const renaming =
		useIsMutating({
			mutationKey: getUpdateNetworkMutationKey(),
			predicate: ({ state }) => {
				const sent = state.variables as
					| { project: string; name: string; data: NetworkUpdate }
					| undefined;
				return (
					sent?.project === project &&
					sent.name === name &&
					sent.data.name !== undefined
				);
			},
		}) > 0;

	const rename = async () => {
		useRenameNetwork.getState().open({ project, name });
		await navigate({
			to: "/projects/$project/networks/$name",
			params: { project, name },
		});
	};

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
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button variant="ghost" size="icon" aria-label={t`Network menu`} />
					}
				>
					<EllipsisIcon strokeWidth={1.75} />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-57.5">
					{!readOnly && (
						<DropdownMenuItem onClick={() => void rename()}>
							<PencilIcon />
							{t`Rename…`}
						</DropdownMenuItem>
					)}
					<DropdownMenuItem
						onClick={() =>
							useMakeCopy
								.getState()
								.open({ project, name, versionId: readOnly?.version_id })
						}
					>
						<CopyIcon />
						{t`Make a copy…`}
					</DropdownMenuItem>
					{!readOnly && (
						<DropdownMenuItem disabled>
							<FolderInputIcon />
							{t`Move to project…`}
							<DropdownMenuShortcut className="tracking-normal">
								{t`Coming soon`}
							</DropdownMenuShortcut>
						</DropdownMenuItem>
					)}
					<DropdownMenuSeparator />
					<DropdownMenuItem disabled>
						<DownloadIcon />
						{t`Export netCDF`}
					</DropdownMenuItem>
					{!readOnly && (
						<>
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
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<ConfirmDeleteDialog
				open={deleting}
				onOpenChange={setDeleting}
				kind="network"
				name={name}
				onDelete={remove}
			/>
		</>
	);
}
