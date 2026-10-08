import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "#/sdk/generated/model/network";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import { Skeleton } from "#/ui/components/skeleton";
import { findVersion } from "./version-label";

// The network body names its version only by id, so the number and title come
// from the version listing.
export function VersionName({
	network,
	link = false,
}: {
	network: Pick<Network, "project" | "name" | "version_id">;
	link?: boolean;
}) {
	const versionId = network.version_id;
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(network.project, network.name),
		enabled: link || versionId != null,
	});
	if (!link && versionId == null) {
		return null;
	}
	if (versions.isPending) {
		return <Skeleton className="h-4 w-32" />;
	}
	if (link && versions.isError) {
		return <span className="text-muted-foreground">Version unavailable</span>;
	}
	const version = findVersion(versions.data?.items, versionId);
	if (version === undefined) {
		return link ? (
			<span className="text-muted-foreground">Unknown version</span>
		) : (
			<span className="font-mono">{versionId}</span>
		);
	}
	if (!link) {
		return (
			<span>
				<span>v{version.version_number}</span>{" "}
				<span className="text-foreground">{version.title}</span>
			</span>
		);
	}
	return (
		<Link
			to="/projects/$project/networks/$name/versions"
			params={{ project: network.project, name: network.name }}
			className="text-primary hover:underline dark:text-foreground"
		>
			<span>v{version.version_number}</span> {version.title}
		</Link>
	);
}
