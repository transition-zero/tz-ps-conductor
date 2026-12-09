import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { getListAllNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	NetworksTable,
	NetworksTableSkeleton,
} from "@/features/networks/networks-table";
import { pollListsWhileMcpServed } from "@/features/projects/list-poll";
import { buttonVariants } from "@/ui/button";
import { ArrowRightIcon } from "@/ui/icons";
import {
	HomeSection,
	HomeSectionError,
	HomeSectionHeader,
	HomeSectionTitle,
} from "./home-section";

export const recentNetworksQueryOptions = () =>
	getListAllNetworksQueryOptions(
		{ sort: "-updated_at", limit: 6 },
		{ query: { retryOnMount: false } },
	);

export function RecentNetworks() {
	const { t } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { data, error, refetch } = useQuery({
		...recentNetworksQueryOptions(),
		refetchInterval: pollListsWhileMcpServed(capabilities),
	});
	if (data?.items.length === 0) return null;
	return (
		<HomeSection>
			<HomeSectionHeader>
				<HomeSectionTitle>{t`Networks`}</HomeSectionTitle>
				<Link
					to="/networks"
					className={buttonVariants({ variant: "ghost", size: "sm" })}
				>
					{t`View all`}
					<ArrowRightIcon data-icon="inline-end" strokeWidth={1.75} />
				</Link>
			</HomeSectionHeader>
			{error && !data ? (
				<HomeSectionError
					title={t`Could not load the networks`}
					error={error}
					onRetry={() => void refetch()}
				/>
			) : data ? (
				<NetworksTable networks={data.items} />
			) : (
				<NetworksTableSkeleton />
			)}
		</HomeSection>
	);
}
