import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { NetworkStatus } from "#/features/networks/network-status";
import { SaveAsNetworkButton } from "#/features/networks/save-as-network-dialog";
import { formatMoment } from "#/features/runs/run-format";
import {
	prefetchRunResults,
	VersionTypeRail,
} from "#/features/runs/solved-components";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { shortId } from "#/lib/short-id";
import {
	getGetNetworkSuspenseQueryOptions,
	getGetNetworkVersionSuspenseQueryOptions,
	getListNetworkVersionsSuspenseQueryOptions,
} from "#/sdk/generated/networks/networks";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
	PageSection,
} from "#/ui/components/page-header";
import { compareLink } from "./compare-sections";
import { RestoreVersionDialog } from "./restore-dialog";
import { findVersion, versionLabel } from "./version-label";
import { VersionSummary } from "./version-summary";

// A version never changes, so its body is read once, as versionBodyQueryOptions reads it.
function versionBodySuspenseQueryOptions(
	project: string,
	name: string,
	version: string,
) {
	return getGetNetworkSuspenseQueryOptions(
		project,
		name,
		{ version },
		{ query: { staleTime: Number.POSITIVE_INFINITY } },
	);
}

export interface VersionPageSearch {
	type?: string;
}

export function readVersionPageSearch(
	search: Record<string, unknown>,
): VersionPageSearch {
	return typeof search.type === "string" ? { type: search.type } : {};
}

export async function loadVersionPage(
	queryClient: QueryClient,
	project: string,
	name: string,
	versionId: string,
	type: string | undefined,
): Promise<void> {
	try {
		await Promise.all([
			queryClient.ensureQueryData(
				getGetNetworkVersionSuspenseQueryOptions(project, name, versionId),
			),
			queryClient.ensureQueryData(
				versionBodySuspenseQueryOptions(project, name, versionId),
			),
			queryClient.ensureQueryData(
				getGetNetworkSuspenseQueryOptions(project, name),
			),
			queryClient.ensureQueryData(
				getListNetworkVersionsSuspenseQueryOptions(project, name),
			),
		]);
	} catch (error) {
		throw notFoundFrom(error, { project, network: name, version: versionId });
	}
	// A read that fails here is left for the grid, which reports it.
	await prefetchRunResults(
		queryClient,
		{ project, network: name, version: versionId },
		type,
	).catch(() => undefined);
}

export function VersionPage({
	project,
	name,
	versionId,
	search,
}: {
	project: string;
	name: string;
	versionId: string;
	search: VersionPageSearch;
}) {
	const { data: version } = useSuspenseQuery(
		getGetNetworkVersionSuspenseQueryOptions(project, name, versionId),
	);
	const { data: body } = useSuspenseQuery(
		versionBodySuspenseQueryOptions(project, name, versionId),
	);
	const { data: network } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, name),
	);
	const { data: versions } = useSuspenseQuery(
		getListNetworkVersionsSuspenseQueryOptions(project, name),
	);
	const navigate = useNavigate();
	const [restoring, setRestoring] = useState(false);
	const isCurrent = network.version_id === versionId;
	const current = findVersion(versions.items, network.version_id);
	const parent = findVersion(versions.items, version.parent_version_id);
	const runId = version.authoring_run_id;
	const compare =
		current === undefined || isCurrent
			? undefined
			: () =>
					void navigate(
						compareLink(project, name, {
							from: versionId,
							to: current.version_id,
						}),
					);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading className="grow">
					<PageHeaderTitle>{versionLabel(version)}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name }}
							className="text-link"
						>
							{name}
						</Link>
						{isCurrent && <Badge variant="secondary">current</Badge>}
						<span aria-hidden>·</span>
						<NetworkStatus status={version.status} />
						<span aria-hidden>·</span>
						<span>{formatMoment(version.created_at)}</span>
						{runId != null && (
							<>
								<span aria-hidden>·</span>
								<Link
									to="/runs/$id"
									params={{ id: runId }}
									className="text-link"
								>
									run {shortId(runId)}
								</Link>
							</>
						)}
						{parent !== undefined && (
							<>
								<span aria-hidden>·</span>
								<Link
									to="/projects/$project/networks/$name/versions/$version"
									params={{ project, name, version: parent.version_id }}
									className="text-link"
								>
									from v{parent.version_number}
								</Link>
							</>
						)}
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					{compare !== undefined && (
						<Button
							variant="outline"
							title="Compare with current"
							onClick={compare}
						>
							Compare
						</Button>
					)}
					<SaveAsNetworkButton
						project={project}
						name={name}
						versionId={versionId}
					>
						Save as…
					</SaveAsNetworkButton>
					{!isCurrent && (
						<Button variant="outline" onClick={() => setRestoring(true)}>
							Restore…
						</Button>
					)}
				</PageHeaderActions>
			</PageHeader>
			{version.description != null && version.description.trim() !== "" && (
				<p className="whitespace-pre-line text-sm">{version.description}</p>
			)}
			<PageSection title="Summary">
				<VersionSummary network={body} runId={runId} />
			</PageSection>
			<VersionTypeRail
				version={{ project, network: name, version: versionId }}
				type={search.type}
				label="Components"
				summary="Read-only"
				typeLink={(urlToken, props) => (
					<Link
						to="/projects/$project/networks/$name/versions/$version"
						params={{ project, name, version: versionId }}
						search={{ type: urlToken }}
						{...props}
					/>
				)}
			/>
			{restoring && (
				<RestoreVersionDialog
					project={project}
					name={name}
					version={version}
					onClose={() => setRestoring(false)}
					onCompare={compare}
				/>
			)}
		</PageBody>
	);
}
