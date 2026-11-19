import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getRouteApi, Navigate } from "@tanstack/react-router";
import { ListAllNetworksSort } from "@tz-ps-conductor/sdk/generated/model/listAllNetworksSort";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { getListAllNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type ReactNode, useRef } from "react";
import type { DataGridSort } from "@/components/data-grid";
import { ListPager } from "@/components/list-pager";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { SearchBox } from "@/components/search-box";
import { NewNetworkButton } from "@/features/home/new-network-button";
import { NETWORKS_PAGE_SIZE } from "@/features/networks/constants";
import {
	NetworksTable,
	NetworksTableSkeleton,
} from "@/features/networks/networks-table";
import { useNewNetwork } from "@/features/networks/use-new-network";
import type { NetworksSearch } from "@/features/networks/utils";
import { EmptyState } from "@/features/projects/empty-state";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { CircleAlertIcon, CustomNetwork, SearchIcon } from "@/ui/icons";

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

export function NetworksPage() {
	const { t } = useLingui();
	const params = routeApi.useSearch();
	const navigate = routeApi.useNavigate();
	const openNewNetwork = useNewNetwork((state) => state.open);
	const { search, sort, page = 1 } = params;
	const { data, error, isPlaceholderData, refetch } = useQuery(
		networksQueryOptions(params),
	);
	const searchBox = useRef<HTMLInputElement>(null);
	const none = data?.total === 0 && !search && !isPlaceholderData;
	const gridSort: DataGridSort | null = sort
		? sort.startsWith("-")
			? { colId: sort.slice(1), direction: "desc" }
			: { colId: sort, direction: "asc" }
		: null;
	const table = (networks: NetworkSummary[], noRows: ReactNode) => (
		<NetworksTable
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
			isPlaceholderData &&
			(data.total > 0 || !search))
	) {
		body = table(
			[],
			<NetworksTableSkeleton
				rows={5}
				className="w-full self-start rounded-none border-0"
			/>,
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
			<div className="mx-auto max-w-310 px-4 pb-8">{body}</div>
		</div>
	);
}
