import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getListAllNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	NetworksTable,
	NetworksTableSkeleton,
} from "@/features/networks/networks-table";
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
	const { data, error } = useQuery(recentNetworksQueryOptions());
	if (data?.items.length === 0) return null;
	return (
		<HomeSection>
			<HomeSectionHeader>
				<HomeSectionTitle>{t`Networks`}</HomeSectionTitle>
			</HomeSectionHeader>
			{error && !data ? (
				<HomeSectionError error={error} />
			) : data ? (
				<NetworksTable networks={data.items} />
			) : (
				<NetworksTableSkeleton />
			)}
		</HomeSection>
	);
}
