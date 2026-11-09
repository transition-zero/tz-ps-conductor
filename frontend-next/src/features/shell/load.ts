import type { QueryClient } from "@tanstack/react-query";
import {
	notFound,
	type ParsedLocation,
	redirect,
} from "@tanstack/react-router";
import { ApiError } from "@tz-ps-composer/sdk/client";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";

async function orNotFound<T>(load: Promise<T>): Promise<T> {
	try {
		return await load;
	} catch (error) {
		throw error instanceof ApiError && error.status === 404
			? notFound()
			: error;
	}
}

export async function loadNetwork(
	queryClient: QueryClient,
	project: string,
	name: string,
) {
	return orNotFound(
		queryClient.ensureQueryData(getGetNetworkQueryOptions(project, name)),
	);
}

export async function loadReadOnlyVersion(
	queryClient: QueryClient,
	{
		project,
		name,
		version,
	}: { project: string; name: string; version: string },
	location: ParsedLocation,
) {
	// fetchQuery, not ensureQueryData: a landed run moves the current version, and a cached
	// one would redirect away from the version asked for.
	const [network] = await Promise.all([
		orNotFound(
			queryClient.fetchQuery(getGetNetworkQueryOptions(project, name)),
		),
		orNotFound(
			queryClient.ensureQueryData(
				getGetNetworkVersionQueryOptions(project, name, version),
			),
		),
	]);
	if (network.version_id === version) {
		const segments = location.pathname.split("/");
		// Drops `versions/$version` from /projects/$project/networks/$name/versions/$version/…
		segments.splice(5, 2);
		throw redirect({
			href: `${segments.join("/")}${location.searchStr}${location.hash && `#${location.hash}`}`,
			replace: true,
		});
	}
}
