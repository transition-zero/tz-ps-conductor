import { useLingui } from "@lingui/react/macro";
import {
	keepPreviousData,
	useIsMutating,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { getRouteApi, Navigate } from "@tanstack/react-router";
import { ListAllNetworksSort } from "@tz-ps-conductor/sdk/generated/model/listAllNetworksSort";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import {
	getDeleteNetworkMutationKey,
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
	getListAllNetworksQueryOptions,
	useDeleteNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type ReactNode, useRef, useState } from "react";
import type { DataGridHandle, DataGridSort } from "@/components/data-grid";
import { ListPager } from "@/components/list-pager";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { SearchBox } from "@/components/search-box";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { NewNetworkButton } from "@/features/home/new-network-button";
import { NETWORKS_PAGE_SIZE } from "@/features/networks/constants";
import { DeleteNetworksDialog } from "@/features/networks/delete-networks-dialog";
import {
	NetworksTable,
	NetworksTableSkeleton,
} from "@/features/networks/networks-table";
import { useNewNetwork } from "@/features/networks/use-new-network";
import type { NetworksSearch } from "@/features/networks/utils";
import { EmptyState } from "@/features/projects/empty-state";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { problemOf } from "@/lib/errors";
import { removeListItems, removePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	CircleAlertIcon,
	CustomNetwork,
	SearchIcon,
	Trash2Icon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/networks");

export const networksQueryOptions = ({
	search,
	sort = "-updated_at",
	page = 1,
}: NetworksSearch) =>
	getListAllNetworksQueryOptions(
		{
			search,
			sort,
			limit: NETWORKS_PAGE_SIZE,
			offset: (page - 1) * NETWORKS_PAGE_SIZE,
		},
		{ query: { placeholderData: keepPreviousData, retryOnMount: false } },
	);

const sameNetwork = (a: NetworkSummary) => (b: NetworkSummary) =>
	a.project === b.project && a.name === b.name;

export function NetworksPage() {
	const { t } = useLingui();
	const params = routeApi.useSearch();
	const navigate = routeApi.useNavigate();
	const openNewNetwork = useNewNetwork((state) => state.open);
	const { search, sort, page = 1 } = params;
	const { data, error, isFetching, isPlaceholderData, refetch } = useQuery(
		networksQueryOptions(params),
	);
	const [removing, setRemoving] = useState(false);
	const deleting =
		useIsMutating({ mutationKey: getDeleteNetworkMutationKey() }) > 0;
	const searchBox = useRef<HTMLInputElement>(null);
	const grid = useRef<DataGridHandle>(null);
	const queryClient = useQueryClient();
	const refresh = useRefreshLists();
	const [ticked, setTicked] = useState<NetworkSummary[]>([]);
	const [confirming, setConfirming] = useState<{
		open: boolean;
		networks: NetworkSummary[];
		deleted?: boolean;
	}>({ open: false, networks: [] });
	const deleteNetwork = useDeleteNetwork({
		mutation: {
			onSuccess: (_, { project, name }) =>
				removePath(queryClient, getGetNetworkQueryKey(project, name)[0]),
			onError: (error, { name }) =>
				toast.add({
					title: t`Could not delete ${name}`,
					description: problemOf(error)?.detail ?? t`Try again.`,
					type: "error",
				}),
		},
	});
	const remove = async (chosen: NetworkSummary[]) => {
		setConfirming({ open: false, networks: chosen, deleted: true });
		setRemoving(true);
		grid.current?.deselectAll();
		const path = getListAllNetworksQueryKey()[0];
		try {
			await queryClient.cancelQueries({ queryKey: [path] });
			removeListItems<NetworkSummary>(queryClient, path, (item) =>
				chosen.some(sameNetwork(item)),
			);
			await Promise.allSettled(
				chosen.map(({ project, name }) =>
					deleteNetwork.mutateAsync({ project, name }),
				),
			);
			await refresh();
		} finally {
			setRemoving(false);
		}
	};
	const none =
		data?.total === 0 &&
		!search &&
		!isPlaceholderData &&
		!removing &&
		!deleting;
	const live =
		isPlaceholderData || !data
			? []
			: ticked.filter((network) => data.items.some(sameNetwork(network)));
	const gridSort: DataGridSort | null = sort
		? sort.startsWith("-")
			? { colId: sort.slice(1), direction: "desc" }
			: { colId: sort, direction: "asc" }
		: null;
	const table = (networks: NetworkSummary[], noRows: ReactNode) => (
		<NetworksTable
			ref={grid}
			onSelectionChange={(rows) => {
				setTicked(rows);
				if (rows.length > 0) return;
				if (document.activeElement?.closest("[role=toolbar]"))
					grid.current?.focus();
				setConfirming((prev) => ({ ...prev, open: false }));
			}}
			networks={networks}
			sort={gridSort}
			serverSort
			onSortChange={(next) =>
				void navigate({
					search: (prev) => ({
						...prev,
						sort: Object.values(ListAllNetworksSort).find(
							(value) =>
								next &&
								value ===
									`${next.direction === "desc" ? "-" : ""}${next.colId}`,
						),
						page: undefined,
					}),
				})
			}
			noRows={noRows}
		/>
	);

	let body: ReactNode;
	if (error && !data) {
		body = (
			<Card className="rounded-xl">
				<EmptyState
					icon={<CircleAlertIcon className="text-destructive" />}
					title={t`Could not load your networks`}
					description={problemOf(error)?.detail ?? t`Try again.`}
				>
					<Button
						variant="outline"
						onClick={() => {
							searchBox.current?.focus();
							void refetch();
						}}
					>
						{t`Retry`}
					</Button>
				</EmptyState>
			</Card>
		);
	} else if (
		!data ||
		(data.items.length === 0 &&
			((isPlaceholderData && (data.total > 0 || !search)) ||
				(isFetching && data.total > 0) ||
				removing ||
				deleting))
	) {
		body = (
			<div className="flex flex-col gap-4">
				{table(
					[],
					<NetworksTableSkeleton
						rows={5}
						className="w-full self-start rounded-none border-0"
					/>,
				)}
			</div>
		);
	} else if (
		data.items.length === 0 &&
		data.total > 0 &&
		page > Math.ceil(data.total / NETWORKS_PAGE_SIZE)
	) {
		const last = Math.ceil(data.total / NETWORKS_PAGE_SIZE);
		body = (
			<Navigate
				to="/networks"
				search={{ ...params, page: last > 1 ? last : undefined }}
				replace
			/>
		);
	} else if (none) {
		body = (
			<Card className="rounded-xl">
				<EmptyState
					icon={<CustomNetwork />}
					title={t`No networks yet`}
					description={t`Networks you create or import appear here.`}
				/>
			</Card>
		);
	} else {
		body = (
			<div className="flex flex-col gap-4">
				{table(
					data.items,
					<EmptyState
						icon={<SearchIcon />}
						title={t`No networks found`}
						description={t`Try a different name.`}
					/>,
				)}
				<ListPager
					page={page}
					total={data.total}
					pageSize={NETWORKS_PAGE_SIZE}
				/>
			</div>
		);
	}

	return (
		<div>
			<PageHeader>
				<PageHeaderTitle>{t`Networks`}</PageHeaderTitle>
				<PageHeaderActions>
					{!none && (
						<SearchBox
							ref={searchBox}
							kind="networks"
							search={search}
							onType={() => grid.current?.deselectAll()}
							onSearch={(next) =>
								void navigate({
									search: (prev) => ({
										...prev,
										search: next,
										page: undefined,
									}),
									replace: true,
								})
							}
						/>
					)}
					<NewNetworkButton
						size="lg"
						onBlank={() => openNewNetwork("blank")}
						onImport={() => openNewNetwork("import")}
						onCopy={
							data && (data.total > 0 || search)
								? () => openNewNetwork("copy")
								: undefined
						}
					/>
				</PageHeaderActions>
			</PageHeader>
			<div className="mx-auto max-w-310 px-4 pb-28">{body}</div>
			<SelectionBar
				count={live.length}
				onClear={() => grid.current?.deselectAll()}
			>
				<SelectionBarAction
					variant="destructive"
					disabled={removing}
					onClick={() => setConfirming({ open: true, networks: live })}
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
					if (!confirming.deleted && live.length > 0) return true;
					const emptied =
						!data?.items.length ||
						(confirming.deleted &&
							data.items.every((network) =>
								confirming.networks.some(sameNetwork(network)),
							));
					(emptied ? searchBox.current : grid.current)?.focus();
					return false;
				}}
			/>
		</div>
	);
}
