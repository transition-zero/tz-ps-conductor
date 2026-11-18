import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, redirect, useNavigate } from "@tanstack/react-router";
import {
	getGetNetworkSuspenseQueryOptions,
	getGetNetworkVersionSuspenseQueryOptions,
	getListNetworkVersionsSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useState } from "react";
import { NetworkConstraints } from "#/features/networks/network-constraints";
import { SaveAsNetworkButton } from "#/features/networks/save-as-network-dialog";
import { formatMoment } from "#/features/runs/run-format";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { shortId } from "#/lib/short-id";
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
import { versionBodySuspenseQueryOptions } from "./version-body";
import { VersionComponentsLink } from "./version-components";
import { findVersion, versionDescription, versionLabel } from "./version-label";
import { VersionLink } from "./version-link";
import { VersionStatus } from "./version-status";
import { VersionSummary } from "./version-summary";

export interface VersionPageSearch {
	type?: string;
}

export function readVersionPageSearch(
	search: Record<string, unknown>,
): VersionPageSearch {
	return typeof search.type === "string" ? { type: search.type } : {};
}

export function redirectTypeQuery(
	params: { project: string; name: string; version: string },
	search: VersionPageSearch,
): void {
	if (search.type !== undefined) {
		throw redirect({
			to: "/projects/$project/networks/$name/components/$type",
			params: {
				project: params.project,
				name: params.name,
				type: search.type,
			},
			search: { version: params.version },
			replace: true,
		});
	}
}

export async function loadVersionPage(
	queryClient: QueryClient,
	project: string,
	name: string,
	versionId: string,
): Promise<void> {
	try {
		await Promise.all([
			queryClient.ensureQueryData(
				getGetNetworkVersionSuspenseQueryOptions(project, name, versionId),
			),
			queryClient.ensureQueryData(
				versionBodySuspenseQueryOptions({
					project,
					network: name,
					version: versionId,
				}),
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
}

export function VersionPage({
	project,
	name,
	versionId,
}: {
	project: string;
	name: string;
	versionId: string;
}) {
	const { data: version } = useSuspenseQuery(
		getGetNetworkVersionSuspenseQueryOptions(project, name, versionId),
	);
	const { data: body } = useSuspenseQuery(
		versionBodySuspenseQueryOptions({
			project,
			network: name,
			version: versionId,
		}),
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
					<PageHeaderTitle>{versionLabel(version, true)}</PageHeaderTitle>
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
						<VersionStatus version={version} versions={versions.items} />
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
								<VersionLink
									version={{
										project,
										network: name,
										version: parent.version_id,
									}}
								>
									from v{parent.version_number}
								</VersionLink>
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
			{versionDescription(version) !== undefined && (
				<p className="whitespace-pre-line text-sm">
					{versionDescription(version)}
				</p>
			)}
			<PageSection title="Summary">
				<VersionSummary network={body} runId={runId} />
			</PageSection>
			<NetworkConstraints network={body} version={versionId} />
			<VersionComponentsLink
				version={{ project, network: name, version: versionId }}
			>
				Components at this version
			</VersionComponentsLink>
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
