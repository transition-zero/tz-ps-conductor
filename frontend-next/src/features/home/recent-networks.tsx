import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { getListAllNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { NetworksTable } from "@/features/networks/networks-table";
import { Skeleton } from "@/ui/skeleton";
import {
	HomeSection,
	HomeSectionError,
	HomeSectionHeader,
	HomeSectionTitle,
} from "./home-section";

const PLACEHOLDERS = Array.from({ length: 6 }, (_, i) => `network-${i}`);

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
				<div className="overflow-hidden rounded-xl border bg-card">
					{PLACEHOLDERS.map((key) => (
						<div
							key={key}
							className="flex h-12 items-center border-b px-3 last:border-b-0"
						>
							<Skeleton className="h-4 w-full" />
						</div>
					))}
				</div>
			)}
		</HomeSection>
	);
}
