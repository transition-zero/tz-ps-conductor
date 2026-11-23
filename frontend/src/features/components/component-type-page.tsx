import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getGetNetworkSuspenseQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect } from "react";
import {
	capabilitiesQueryOptions,
	keepsHistory,
	loadCapabilities,
} from "#/features/capabilities/capabilities";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import {
	ComponentTypeGridPage,
	loadComponentTypeGridPage,
} from "./component-type-grid-page";
import {
	ComponentTypeVersionPage,
	loadComponentTypeVersionPage,
} from "./component-type-version-page";
import { olderVersion } from "./older-version";

// `add` opens the Add sheet once the page shows, as a link from elsewhere asks.
// `version` is a version id; without it, or where it is the latest, the page edits.
export interface ComponentTypeSearch {
	add?: true;
	version?: string;
}

export function readComponentTypeSearch(
	search: Record<string, unknown>,
): ComponentTypeSearch {
	const version = search.version;
	return {
		...(search.add === true || search.add === "true" ? { add: true } : {}),
		...((typeof version === "string" || typeof version === "number") &&
		String(version) !== ""
			? { version: String(version) }
			: {}),
	};
}

export async function loadComponentTypePage(
	queryClient: QueryClient,
	project: string,
	network: string,
	type: string,
	{ version }: Pick<ComponentTypeSearch, "version">,
): Promise<void> {
	const { network_history: history } = await loadCapabilities(queryClient);
	let latest: string | null | undefined;
	try {
		({ version_id: latest } = await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, network),
		));
	} catch (error) {
		throw notFoundFrom(error, { project, network, componentType: type });
	}
	const older = olderVersion(version, latest, history.is_available);
	if (older === undefined) {
		await loadComponentTypeGridPage(queryClient, project, network, type);
	} else {
		await loadComponentTypeVersionPage(
			queryClient,
			project,
			network,
			type,
			older,
		);
	}
}

export function ComponentTypePage({
	project,
	network,
	type,
	search,
}: {
	project: string;
	network: string;
	type: string;
	search: ComponentTypeSearch;
}) {
	const { data: current } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network),
	);
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	const older = olderVersion(search.version, current.version_id, isHistoryKept);
	const navigate = useNavigate();
	// A `version` naming the latest would turn the page read-only once a save moves the
	// latest on, so it is dropped while it still names it.
	const namesLatest =
		search.version !== undefined && search.version === current.version_id;
	useEffect(() => {
		if (namesLatest) {
			void navigate({
				to: "/projects/$project/networks/$name/components/$type",
				params: { project, name: network, type },
				search: ({ version: _, ...rest }) => rest,
				replace: true,
			});
		}
	}, [namesLatest, navigate, project, network, type]);
	return older === undefined ? (
		<ComponentTypeGridPage
			project={project}
			network={network}
			type={type}
			add={search.add === true}
		/>
	) : (
		<ComponentTypeVersionPage
			project={project}
			network={network}
			type={type}
			version={older}
		/>
	);
}
