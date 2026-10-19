import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "#/sdk/generated/model/network";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import { Skeleton } from "#/ui/components/skeleton";
import { findVersion } from "./version-label";
import { VersionLink } from "./version-link";

// The network body names its version only by id, so the number and title come
// from the version listing.
// `link` leads to the network's versions, or to this version's own page.
export function VersionName({
	network,
	link,
}: {
	network: Pick<Network, "project" | "name" | "version_id">;
	link?: "versions" | "version";
}) {
	const versionId = network.version_id;
	const versions = useQuery({
		...getListNetworkVersionsQueryOptions(network.project, network.name),
		enabled: link === "versions" || versionId != null,
	});
	if (link !== "versions" && versionId == null) {
		return null;
	}
	if (versions.isPending) {
		return <Skeleton className="h-4 w-32" />;
	}
	if (link === "versions" && versions.isError) {
		return <span className="text-muted-foreground">Version unavailable</span>;
	}
	const version = findVersion(versions.data?.items, versionId);
	if (version === undefined) {
		return link === "versions" ? (
			<span className="text-muted-foreground">Unknown version</span>
		) : (
			<span className="font-mono">{versionId}</span>
		);
	}
	if (link === "version") {
		return (
			<VersionLink
				version={{
					project: network.project,
					network: network.name,
					version: version.version_id,
				}}
			>
				<span>v{version.version_number}</span> {version.title}
			</VersionLink>
		);
	}
	if (link === undefined) {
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
			className="text-link"
		>
			<span>v{version.version_number}</span> {version.title}
		</Link>
	);
}
