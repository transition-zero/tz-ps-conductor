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

export async function loadNetwork(
	queryClient: QueryClient,
	project: string,
	name: string,
) {
	try {
		await queryClient.ensureQueryData(getGetNetworkQueryOptions(project, name));
	} catch (error) {
		if (error instanceof ApiError && error.status === 404) {
			throw notFound();
		}
		throw error;
	}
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
	let currentVersion: string | null | undefined;
	try {
		// fetchQuery, not ensureQueryData: a landed run moves the current version, and a
		// cached one would redirect away from the version asked for.
		const [network] = await Promise.all([
			queryClient.fetchQuery(getGetNetworkQueryOptions(project, name)),
			queryClient.ensureQueryData(
				getGetNetworkVersionQueryOptions(project, name, version),
			),
		]);
		currentVersion = network.version_id;
	} catch (error) {
		if (error instanceof ApiError && error.status === 404) {
			throw notFound();
		}
		throw error;
	}
	if (currentVersion === version) {
		const segments = location.pathname.split("/");
		// Drops `versions/$version` from /projects/$project/networks/$name/versions/$version/…
		segments.splice(5, 2);
		throw redirect({
			href: `${segments.join("/")}${location.searchStr}${location.hash && `#${location.hash}`}`,
			replace: true,
		});
	}
}
