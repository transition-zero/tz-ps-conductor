import { useQuery } from "@tanstack/react-query";
import type { Network } from "#/sdk/generated/model/network";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import { Skeleton } from "#/ui/components/skeleton";

// The network body names its version only by id, so the number and title come
// from the version listing.
export function NetworkVersion({ network }: { network: Network }) {
	const versions = useQuery(
		getListNetworkVersionsQueryOptions(network.project, network.name),
	);
	if (versions.isPending) {
		return <Skeleton className="h-4 w-32" />;
	}
	if (versions.isError) {
		return <span className="text-muted-foreground">Version unavailable</span>;
	}
	const version = versions.data.items.find(
		(item) => item.version_id === network.version_id,
	);
	if (version === undefined) {
		return <span className="text-muted-foreground">Unknown version</span>;
	}
	return (
		<span>
			<span className="text-muted-foreground">v{version.version_number}</span>{" "}
			{version.title}
		</span>
	);
}
