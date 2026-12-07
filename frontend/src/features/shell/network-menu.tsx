import { useLingui } from "@lingui/react/macro";
import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { NetworkUpdate } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	getListNetworkVersionsQueryOptions,
	getUpdateNetworkMutationKey,
	useDeleteNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListRunsQueryKey } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useState } from "react";
import { ConfirmDeleteDialog } from "@/components/confirm-delete-dialog";
import {
	holdHandover,
	writeRefusal,
	writesNetwork,
} from "@/features/drafts/draft-lock";
import { forgetNetworkOnDelete } from "@/features/drafts/forget-on-delete";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { changeCount } from "@/features/drafts/utils";
import { changesLink, changesPair } from "@/features/history/utils";
import { ExportMenuItems } from "@/features/networks/export-menu-items";
import { useExportableFormats } from "@/features/networks/use-exportable-formats";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import { useRenameNetwork } from "@/features/networks/use-rename-network";
import { track } from "@/features/product-tips/track";
import { useCancelSolve } from "@/features/runs/use-cancel-solve";
import {
	isInFlight,
	liveOrLatest,
	recentRunsQueryOptions,
} from "@/features/runs/utils";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";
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
	CircleStopIcon,
	CopyIcon,
	EllipsisIcon,
	FolderInputIcon,
	GitCompareIcon,
	PencilIcon,
	Trash2Icon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

function CompareVersionsItem({
	project,
	name,
	separated,
}: {
	project: string;
	name: string;
	separated: boolean;
}) {
	const { t } = useLingui();
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const versions = useNetworkVersions(project, name);
	const pair = changesPair(
		versions.data?.items ?? [],
		network.data?.version_id,
	);
	const pending = network.isPending || versions.isPending;
	if (pair === null && !pending) return null;
	return (
		<>
			{separated && <DropdownMenuSeparator />}
			<DropdownMenuItem
				disabled={pair === null}
				render={
					pair === null ? undefined : (
						<Link {...changesLink(project, name, pair)} />
					)
				}
			>
				<GitCompareIcon />
				{t`Compare versions`}
			</DropdownMenuItem>
		</>
	);
}

export function NetworkMenu() {
	const { t } = useLingui();
	const { project = "", name = "" } = useParams({ strict: false });
	const readOnly = useReadOnlyVersion();
	const access = useDraftAccess();
	const writes = access === "writer";
	const keepsHistory = keepsNetworkHistory(
		useQuery(getGetCapabilitiesQueryOptions()).data,
	);
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const deleteNetwork = useDeleteNetwork({
		mutation: {
			onSuccess: (_, deleted) =>
				queryClient.removeQueries({
					queryKey: getListRunsQueryKey({
						project: deleted.project,
						network: deleted.name,
					}),
				}),
		},
	});
	// The network the confirmation was opened for: the menu outlives a move to another.
	const [deleting, setDeleting] = useState<{ project: string; name: string }>();
	if (
		deleting !== undefined &&
		(deleting.project !== project || deleting.name !== name || !writes)
	)
		setDeleting(undefined);
	const latest = liveOrLatest(
		useQuery({
			...recentRunsQueryOptions(project, name),
			enabled: !readOnly,
		}).data?.items,
	);
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const framework =
		network.data?.framework ?? (network.isError ? null : undefined);
	const exportFormats = useExportableFormats(framework);
	const drafted = changeCount(useDraftRecord(project, name, !readOnly)) > 0;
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

	const readVersions = () =>
		void Promise.all([
			queryClient.query(getListNetworkVersionsQueryOptions(project, name)),
			queryClient.query(getGetNetworkQueryOptions(project, name)),
		]).catch(() => {});

	const rename = async () => {
		useRenameNetwork.getState().open({ project, name });
		await navigate({
			to: "/projects/$project/networks/$name",
			params: { project, name },
		});
	};

	const remove = async (target: { project: string; name: string }) => {
		const { project, name } = target;
		const done = await holdHandover(
			project,
			name,
			async () => {
				if (!writesNetwork(project, name)) return undefined;
				await removeNow(target);
				return true;
			},
			false,
		);
		return done === undefined ? writeRefusal(project, name) : undefined;
	};

	const removeNow = async ({
		project,
		name,
	}: {
		project: string;
		name: string;
	}) => {
		await navigate({ to: "/" });
		const sentAt = Date.now();
		try {
			if (!writesNetwork(project, name)) {
				toast.add({ title: writeRefusal(project, name), type: "error" });
				return;
			}
			await deleteNetwork.mutateAsync({ project, name });
			track("networks_deleted", { count: 1 });
			toast.add({ title: t`Deleted ${name}`, type: "success" });
			void forgetNetworkOnDelete(project, name, sentAt);
		} catch (error) {
			if (isApiNotFound(error)) {
				toast.add({ title: t`Deleted ${name}`, type: "success" });
				void forgetNetworkOnDelete(project, name, sentAt);
			} else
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
	};

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					onPointerEnter={keepsHistory ? readVersions : undefined}
					onFocus={keepsHistory ? readVersions : undefined}
					render={
						<Button variant="ghost" size="icon" aria-label={t`Network menu`} />
					}
				>
					<EllipsisIcon strokeWidth={1.75} />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-84">
					{writes && (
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
					<ExportMenuItems
						separated
						project={project}
						name={name}
						framework={framework}
						version={readOnly?.version_id}
						drafted={drafted}
					/>
					{keepsHistory && (
						<CompareVersionsItem
							project={project}
							name={name}
							separated={
								Array.isArray(exportFormats) && exportFormats.length === 0
							}
						/>
					)}
					{writes && (
						<>
							<DropdownMenuSeparator />
							{drafted && latest !== undefined && isInFlight(latest) && (
								<DropdownMenuItem
									onClick={() =>
										useCancelSolve
											.getState()
											.open({ runId: latest.id, project, name })
									}
								>
									<CircleStopIcon />
									{t`Cancel solve`}
								</DropdownMenuItem>
							)}
							{drafted && (
								<DropdownMenuItem
									variant="destructive"
									onClick={() =>
										useDiscardDraft.getState().open({ project, name })
									}
								>
									<Trash2Icon />
									{t`Discard draft`}
								</DropdownMenuItem>
							)}
							{/* The delete names the network as it is now: a rename landing first
							    would make it a 404, which reads as already deleted. */}
							<DropdownMenuItem
								variant="destructive"
								disabled={renaming}
								onClick={() => setDeleting({ project, name })}
							>
								<Trash2Icon />
								{t`Delete…`}
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<ConfirmDeleteDialog
				open={deleting !== undefined}
				onOpenChange={(open) => {
					if (!open) setDeleting(undefined);
				}}
				kind="network"
				name={deleting?.name ?? name}
				onDelete={() =>
					deleting === undefined ||
					deleting.project !== project ||
					deleting.name !== name
						? Promise.resolve(writeRefusal(project, name))
						: remove(deleting)
				}
			/>
		</>
	);
}
