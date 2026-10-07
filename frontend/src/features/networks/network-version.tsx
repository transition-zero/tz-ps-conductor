import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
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
	const count = versions.data.items.length;
	return (
		<span>
			<Link
				to="/projects/$project/networks/$name/versions"
				params={{ project: network.project, name: network.name }}
				className="text-primary hover:underline dark:text-foreground"
			>
				<span>v{version.version_number}</span> {version.title}
			</Link>{" "}
			<span className="text-muted-foreground">
				· {count} {count === 1 ? "version" : "versions"}
			</span>
		</span>
	);
}
