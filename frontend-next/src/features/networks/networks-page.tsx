import { useLingui } from "@lingui/react/macro";
import {
	keepPreviousData,
	useIsMutating,
	useQuery,
} from "@tanstack/react-query";
import {
	getRouteApi,
	Navigate,
	useMatchRoute,
	useRouter,
} from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { ListAllNetworksSort } from "@tz-ps-conductor/sdk/generated/model/listAllNetworksSort";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import {
	getDeleteNetworkMutationKey,
	getListAllNetworksQueryKey,
	getListAllNetworksQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type ReactNode, useRef, useState } from "react";
import {
	type DataGridHandle,
	fromGridSort,
	toGridSort,
} from "@/components/data-grid";
import { ListPager } from "@/components/list-pager";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { SearchBox } from "@/components/search-box";
import { NewNetworkButton } from "@/features/home/new-network-button";
import { NETWORKS_PAGE_SIZE } from "@/features/networks/constants";
import { DeleteNetworksBar } from "@/features/networks/delete-networks-bar";
import {
	NetworksTable,
	NetworksTableSkeleton,
} from "@/features/networks/networks-table";
import { useNewNetwork } from "@/features/networks/use-new-network";
import type { NetworksSearch } from "@/features/networks/utils";
import { EmptyState } from "@/features/projects/empty-state";
import { pollListsWhileMcpServed } from "@/features/projects/list-poll";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { CircleAlertIcon, CustomNetwork, SearchIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/networks");
const DEFAULT_SORT: ListAllNetworksSort = "-updated_at";

export const networksQueryOptions = ({
	search,
	sort = DEFAULT_SORT,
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
	const matchRoute = useMatchRoute();
	const router = useRouter();
	const openNewNetwork = useNewNetwork((state) => state.open);
	const { search, sort, page = 1 } = params;
	const capabilities = useQuery(getGetCapabilitiesQueryOptions()).data;
	const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({
		...networksQueryOptions(params),
		refetchInterval: pollListsWhileMcpServed(capabilities),
	});
	const [removing, setRemoving] = useState<NetworkSummary[]>();
	const deleting =
		useIsMutating({ mutationKey: getDeleteNetworkMutationKey() }) > 0;
	const searchBox = useRef<HTMLInputElement>(null);
	const grid = useRef<DataGridHandle>(null);
	const [ticked, setTicked] = useState<NetworkSummary[]>([]);
	const none =
		data?.total === 0 &&
		!search &&
		!isPlaceholderData &&
		!removing &&
		!deleting;
	const shown = removing
		? data?.items.filter((network) => !removing.some(sameNetwork(network)))
		: data?.items;
	const live =
		isPlaceholderData || !data
			? []
			: ticked.filter((network) => data.items.some(sameNetwork(network)));
	const table = (networks: NetworkSummary[], noRows: ReactNode) => (
		<NetworksTable
			ref={grid}
			onSelectionChange={(rows) => {
				setTicked(rows);
				if (
					rows.length === 0 &&
					document.activeElement?.closest("[role=toolbar]")
				)
					grid.current?.focus();
			}}
			networks={networks}
			sort={toGridSort(sort ?? DEFAULT_SORT)}
			serverSort
			onSortChange={(next) => {
				const chosen = fromGridSort(next, Object.values(ListAllNetworksSort));
				void navigate({
					search: (prev) => ({
						...prev,
						sort: chosen === DEFAULT_SORT ? undefined : chosen,
						page: undefined,
					}),
				});
			}}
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
		!shown ||
		(shown.length === 0 &&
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
					shown,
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
							onSearch={(next) => {
								if (
									!matchRoute({
										to: "/networks",
										pending: router.state.status === "pending",
									})
								)
									return;
								void navigate({
									search: (prev) => ({
										...prev,
										search: next,
										page: undefined,
									}),
									replace: true,
								});
							}}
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
			<DeleteNetworksBar
				ticked={live}
				shown={data?.items ?? []}
				listPath={getListAllNetworksQueryKey()[0]}
				grid={grid}
				searchBox={searchBox}
				onRemovingChange={setRemoving}
			/>
		</div>
	);
}
