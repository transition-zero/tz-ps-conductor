import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getListNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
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
	const capabilities = useQuery(capabilitiesQueryOptions());
	if (link !== "versions" && versionId == null) {
		return null;
	}
	if (versions.isPending || capabilities.isPending) {
		return <Skeleton className="h-4 w-32" />;
	}
	if (link === "versions" && versions.isError) {
		return <span className="text-muted-foreground">Version unavailable</span>;
	}
	const isHistoryKept = keepsHistory(capabilities.data);
	const version = findVersion(versions.data?.items, versionId);
	if (version === undefined) {
		return link === "versions" ? (
			<span className="text-muted-foreground">Unknown version</span>
		) : (
			<span className="font-mono">{versionId}</span>
		);
	}
	const linked = link === "versions" || (link === "version" && isHistoryKept);
	const name = isHistoryKept ? (
		<>
			<span>v{version.version_number}</span>{" "}
			<span className={linked ? undefined : "text-foreground"}>
				{version.title}
			</span>
		</>
	) : (
		<span className={linked ? undefined : "text-foreground"}>
			Current version
		</span>
	);
	if (!linked) {
		return <span>{name}</span>;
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
				{name}
			</VersionLink>
		);
	}
	return (
		<Link
			to="/projects/$project/networks/$name/versions"
			params={{ project: network.project, name: network.name }}
			className="text-link"
		>
			{name}
		</Link>
	);
}
