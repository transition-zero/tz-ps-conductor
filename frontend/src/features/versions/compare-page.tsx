import { ArrowRightIcon, ArrowsLeftRightIcon } from "@phosphor-icons/react";
import {
	type QueryClient,
	useQueries,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { SaveAsNetworkDialog } from "#/features/networks/save-as-network-dialog";
import { formatMoment } from "#/features/runs/run-format";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { shortId } from "#/lib/short-id";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import type { NetworkVersionComparison } from "#/sdk/generated/model/networkVersionComparison";
import {
	getCompareNetworkVersionsSuspenseQueryOptions,
	getGetNetworkSuspenseQueryOptions,
	getListNetworkVersionsSuspenseQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import { Button, buttonVariants } from "#/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import {
	compareLink,
	DescriptionSection,
	SeriesSection,
	SummaryChips,
	seriesChangeCount,
	TimeAxisSection,
	TypeSection,
} from "./compare-sections";
import { RestoreVersionDialog } from "./restore-dialog";

export interface CompareSearch {
	from: string;
	to: string;
}

function readId(value: unknown): string {
	return typeof value === "string" ? value : "";
}

export function readCompareSearch(
	search: Record<string, unknown>,
): CompareSearch {
	return { from: readId(search.from), to: readId(search.to) };
}

interface CompareLoad {
	missing?: { title: string; detail: string };
}

export async function loadComparePage(
	queryClient: QueryClient,
	project: string,
	name: string,
	search: CompareSearch,
): Promise<CompareLoad> {
	try {
		const { framework } = await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, name),
		);
		void queryClient.prefetchQuery(
			getListFrameworkComponentTypesQueryOptions(framework),
		);
		await queryClient.ensureQueryData(
			getListNetworkVersionsSuspenseQueryOptions(project, name),
		);
	} catch (error) {
		throw notFoundFrom(error, { project, network: name });
	}
	if (search.from === "" || search.to === "") {
		return {
			missing: {
				title: "Choose two versions",
				detail: "Choose two versions to compare.",
			},
		};
	}
	try {
		await queryClient.ensureQueryData(
			getCompareNetworkVersionsSuspenseQueryOptions(project, name, search),
		);
		return {};
	} catch (error) {
		const problem = readProblem(error);
		if (problem !== undefined && problemSlug(problem) === "version-not-found") {
			return {
				missing: { title: "Version not found", detail: problem.detail },
			};
		}
		throw notFoundFrom(error, { project, network: name });
	}
}

export function ComparePage({
	project,
	name,
	search,
	load,
}: {
	project: string;
	name: string;
	search: CompareSearch;
	load: CompareLoad;
}) {
	if (load.missing !== undefined) {
		return (
			<Empty className="absolute inset-0">
				<EmptyHeader>
					<EmptyTitle>{load.missing.title}</EmptyTitle>
					<EmptyDescription>{load.missing.detail}</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Link
						to="/projects/$project/networks/$name/versions"
						params={{ project, name }}
						className={buttonVariants({ variant: "outline" })}
					>
						Back to Versions
					</Link>
				</EmptyContent>
			</Empty>
		);
	}
	return <Comparison project={project} name={name} search={search} />;
}

function Comparison({
	project,
	name,
	search,
}: {
	project: string;
	name: string;
	search: CompareSearch;
}) {
	const navigate = useNavigate();
	const { data: network } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, name),
	);
	const { data: comparison } = useSuspenseQuery(
		getCompareNetworkVersionsSuspenseQueryOptions(project, name, search),
	);
	const [restoring, setRestoring] = useState(false);
	const [copying, setCopying] = useState<string>();
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const { names } = typeMaps(types.data?.items ?? []);
	const typeName = (token: string) => typeNameOf(names, token);
	const tokens = Object.keys(comparison.components);
	const descriptions = useQueries({
		queries: tokens.map((token) =>
			getGetFrameworkComponentTypeQueryOptions(network.framework, token),
		),
	});
	const unitsOf = (token: string): ReadonlyMap<string, string> =>
		new Map(
			(descriptions[tokens.indexOf(token)]?.data?.fields ?? []).flatMap(
				(field) => (field.unit === null ? [] : [[field.name, field.unit]]),
			),
		);
	const { from, to } = comparison;
	const isCurrent = (version: NetworkVersion) =>
		version.version_id === network.version_id;
	const same = holdsSameContent(comparison);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading className="grow">
					<PageHeaderTitle>Compare versions</PageHeaderTitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<Button
						variant="outline"
						onClick={() =>
							void navigate(
								compareLink(project, name, {
									from: search.to,
									to: search.from,
								}),
							)
						}
					>
						<ArrowsLeftRightIcon data-icon="inline-start" />
						Swap
					</Button>
					{[from, ...(isCurrent(to) ? [] : [to])].map((version) => (
						<Button
							key={version.version_id}
							variant="outline"
							onClick={() => setCopying(version.version_id)}
						>
							Save v{version.version_number} as new network…
						</Button>
					))}
					{!isCurrent(from) && (
						<Button variant="outline" onClick={() => setRestoring(true)}>
							Restore v{from.version_number}…
						</Button>
					)}
				</PageHeaderActions>
			</PageHeader>
			<div className="flex flex-wrap items-center gap-3">
				<VersionCard label="From" version={from} current={isCurrent(from)} />
				<ArrowRightIcon aria-hidden className="text-muted-foreground" />
				<VersionCard label="To" version={to} current={isCurrent(to)} />
			</div>
			<SummaryChips comparison={comparison} />
			{same ? (
				<p className="text-muted-foreground text-sm">
					These versions hold the same content.
				</p>
			) : (
				<div className="flex flex-col overflow-hidden rounded-lg border bg-card">
					{Object.entries(comparison.components).map(([token, changes]) => (
						<TypeSection
							key={token}
							project={project}
							name={name}
							token={token}
							typeName={typeName(token)}
							units={unitsOf(token)}
							changes={changes}
						/>
					))}
					{comparison.description.changed && (
						<DescriptionSection
							from={comparison.description.from}
							to={comparison.description.to}
						/>
					)}
					{comparison.timesteps.changed && (
						<TimeAxisSection
							from={comparison.timesteps.from}
							to={comparison.timesteps.to}
						/>
					)}
					<SeriesSection comparison={comparison} typeName={typeName} />
				</div>
			)}
			<SaveAsNetworkDialog
				project={project}
				name={name}
				versionId={copying}
				open={copying !== undefined}
				onOpenChange={(open) => {
					if (!open) {
						setCopying(undefined);
					}
				}}
			/>
			{restoring && (
				<RestoreVersionDialog
					project={project}
					name={name}
					version={from}
					onClose={() => setRestoring(false)}
					onCompare={
						to.version_id === network.version_id
							? undefined
							: () => {
									setRestoring(false);
									void navigate(
										compareLink(project, name, {
											from: from.version_id,
											to: network.version_id ?? to.version_id,
										}),
									);
								}
					}
				/>
			)}
		</PageBody>
	);
}

function holdsSameContent(comparison: NetworkVersionComparison): boolean {
	return (
		Object.keys(comparison.components).length === 0 &&
		!comparison.timesteps.changed &&
		!comparison.description.changed &&
		seriesChangeCount(comparison) === 0
	);
}

function VersionCard({
	label,
	version,
	current,
}: {
	label: string;
	version: NetworkVersion;
	current: boolean;
}) {
	return (
		<article
			aria-label={label}
			className="flex min-w-0 flex-col gap-0.5 rounded-lg border bg-card px-3 py-2 text-sm"
		>
			<p className="flex min-w-0 items-center gap-2">
				<span className="truncate">
					{label} <strong>v{version.version_number}</strong> {version.title}
				</span>
				{current && <Badge variant="secondary">current</Badge>}
			</p>
			<p className="text-muted-foreground text-xs tabular-nums">
				{formatMoment(version.created_at)} ·{" "}
				<span className="font-mono" title={version.version_id}>
					{shortId(version.version_id)}
				</span>
			</p>
		</article>
	);
}
