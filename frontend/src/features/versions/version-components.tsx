import { type QueryClient, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { heldTypes } from "#/features/components/type-label";
import {
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import {
	type VersionRef,
	versionBodyQueryOptions,
	versionBodySuspenseQueryOptions,
} from "./version-body";

export async function firstHeldType(
	queryClient: QueryClient,
	version: VersionRef,
): Promise<string | undefined> {
	const network = await queryClient.ensureQueryData(
		versionBodySuspenseQueryOptions(version),
	);
	const types = await queryClient.ensureQueryData(
		getListFrameworkComponentTypesSuspenseQueryOptions(network.framework),
	);
	return heldTypes(types.items, network.component_counts ?? {})[0]?.url_token;
}

// Opens the first type the version holds, read-only where the version is not the latest.
export function VersionComponentsLink({
	version,
	children,
}: {
	version: VersionRef;
	children: string;
}) {
	const network = useQuery(versionBodyQueryOptions(version));
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(
			network.data?.framework ?? "",
		),
		enabled: network.data !== undefined,
	});
	const type =
		network.data === undefined || types.data === undefined
			? undefined
			: heldTypes(types.data.items, network.data.component_counts ?? {})[0]
					?.url_token;
	if (type === undefined) {
		return null;
	}
	return (
		<Link
			to="/projects/$project/networks/$name/components/$type"
			params={{ project: version.project, name: version.network, type }}
			search={{ version: version.version }}
			className="text-link"
		>
			{children}
		</Link>
	);
}
