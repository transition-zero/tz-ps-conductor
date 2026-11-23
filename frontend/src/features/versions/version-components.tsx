import { type QueryClient, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import {
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import type { ReactNode } from "react";
import { heldTypes } from "#/features/components/type-label";
import { writtenVersion } from "#/features/runs/solved";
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

function useFirstHeldType(version: VersionRef): string | undefined {
	const network = useQuery(versionBodyQueryOptions(version));
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(
			network.data?.framework ?? "",
		),
		enabled: network.data !== undefined,
	});
	return network.data === undefined || types.data === undefined
		? undefined
		: heldTypes(types.data.items, network.data.component_counts ?? {})[0]
				?.url_token;
}

// Opens the first type the version holds, read-only where the version is not the latest.
export function VersionComponentsLink({
	version,
	children,
}: {
	version: VersionRef;
	children: string;
}) {
	const type = useFirstHeldType(version);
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

interface RunResultsLinkProps {
	run: Run;
	className?: string;
	"aria-label"?: string;
	children: ReactNode;
}

// A run's results are its output version's components, read-only. The run's own page
// stands in until the version's first type is known, and where it holds none.
export function RunResultsLink({ run, ...link }: RunResultsLinkProps) {
	const solved = writtenVersion(run);
	return solved === undefined ? (
		<RunPageLink run={run} {...link} />
	) : (
		<SolvedResultsLink run={run} solved={solved} {...link} />
	);
}

function SolvedResultsLink({
	solved,
	...link
}: RunResultsLinkProps & { solved: VersionRef }) {
	const type = useFirstHeldType(solved);
	return type === undefined ? (
		<RunPageLink {...link} />
	) : (
		<Link
			to="/projects/$project/networks/$name/components/$type"
			params={{ project: solved.project, name: solved.network, type }}
			search={{ version: solved.version }}
			className={link.className}
			aria-label={link["aria-label"]}
		>
			{link.children}
		</Link>
	);
}

function RunPageLink({ run, children, ...link }: RunResultsLinkProps) {
	return (
		<Link
			to="/runs/$id"
			params={{ id: run.id }}
			className={link.className}
			aria-label={link["aria-label"]}
		>
			{children}
		</Link>
	);
}
