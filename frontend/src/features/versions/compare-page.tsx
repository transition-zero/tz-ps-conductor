import { ArrowRightIcon, ArrowsLeftRightIcon } from "@phosphor-icons/react";
import {
	type QueryClient,
	useQueries,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { type ReactNode, useState } from "react";
import { displayValue } from "#/features/components/grid/values";
import { problemSlug, readProblem } from "#/features/projects/problem";
import { formatMoment } from "#/features/runs/run-format";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import type { ComponentTypeComparison } from "#/sdk/generated/model/componentTypeComparison";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import type { NetworkVersionComparison } from "#/sdk/generated/model/networkVersionComparison";
import type { TimestepsSummary } from "#/sdk/generated/model/timestepsSummary";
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
import { RestoreVersionDialog } from "./restore-dialog";

export interface CompareSearch {
	from: string;
	to: string;
}

// The router parses each search value as JSON, so an all-digit id typed into the
// address arrives as a number.
function readId(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}
	return typeof value === "number" ? String(value) : "";
}

export function readCompareSearch(
	search: Record<string, unknown>,
): CompareSearch {
	return { from: readId(search.from), to: readId(search.to) };
}

export interface CompareLoad {
	missing?: { title: string; detail: string };
}

function comparisonOptions(
	project: string,
	name: string,
	search: CompareSearch,
) {
	return getCompareNetworkVersionsSuspenseQueryOptions(project, name, search);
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
		await queryClient.ensureQueryData(comparisonOptions(project, name, search));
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
		comparisonOptions(project, name, search),
	);
	const [restoring, setRestoring] = useState(false);
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const typeName = (token: string) =>
		types.data?.items.find((item) => item.url_token === token)
			?.component_type ?? token;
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
							void navigate({
								to: "/projects/$project/networks/$name/versions/compare",
								params: { project, name },
								search: { from: search.to, to: search.from },
							})
						}
					>
						<ArrowsLeftRightIcon data-icon="inline-start" />
						Swap
					</Button>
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
						<Section label="Description" counts={[]}>
							<li className={ROW}>
								<ChangeBadge kind="changed" />
								<ValueChange
									from={comparison.description.from || "none"}
									to={comparison.description.to || "none"}
								/>
							</li>
						</Section>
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
									void navigate({
										to: "/projects/$project/networks/$name/versions/compare",
										params: { project, name },
										search: {
											from: from.version_id,
											to: network.version_id ?? to.version_id,
										},
									});
								}
					}
				/>
			)}
		</PageBody>
	);
}

function holdsSameContent(comparison: NetworkVersionComparison): boolean {
	const { series } = comparison;
	return (
		Object.keys(comparison.components).length === 0 &&
		!comparison.timesteps.changed &&
		!comparison.description.changed &&
		series.added.length + series.removed.length + series.changed.length === 0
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
					{version.version_id.slice(0, 8)}
				</span>
			</p>
		</article>
	);
}

const CHIP = "rounded-full border px-2.5 py-0.5 text-sm";

function SummaryChips({
	comparison,
}: {
	comparison: NetworkVersionComparison;
}) {
	const { summary, series, timesteps } = comparison;
	const seriesCount =
		series.added.length + series.removed.length + series.changed.length;
	return (
		<ul aria-label="Summary" className="flex flex-wrap gap-2">
			<li className={cn(CHIP, summary.added > 0 && TONE.added)}>
				+{summary.added} added
			</li>
			<li className={cn(CHIP, summary.removed > 0 && TONE.removed)}>
				−{summary.removed} removed
			</li>
			<li className={cn(CHIP, summary.changed > 0 && TONE.changed)}>
				~{summary.changed} changed
			</li>
			<li className={cn(CHIP, timesteps.changed && TONE.changed)}>
				Time axis {timesteps.changed ? "changed" : "unchanged"}
			</li>
			<li className={cn(CHIP, seriesCount > 0 && TONE.changed)}>
				Series: {series.added.length} added · {series.removed.length} removed ·{" "}
				{series.changed.length} changed
			</li>
		</ul>
	);
}

type ChangeKind = "added" | "removed" | "changed";

const TONE: Record<ChangeKind, string> = {
	added: "border-success/40 bg-success/10 text-success",
	removed: "border-destructive/40 bg-destructive/10 text-destructive",
	changed: "border-warning/40 bg-warning/15 text-warning",
};

function ChangeBadge({ kind }: { kind: ChangeKind }) {
	return (
		<span
			className={cn(
				"w-16 shrink-0 rounded px-1.5 py-0.5 text-center font-medium text-xs",
				TONE[kind],
			)}
		>
			{kind}
		</span>
	);
}

const ROW = "flex items-start gap-4 border-t px-4 py-2.5 text-sm";

function Section({
	label,
	counts,
	children,
}: {
	label: string;
	counts: [number, ChangeKind][];
	children: ReactNode;
}) {
	const shown = counts.filter(([count]) => count > 0);
	return (
		<section aria-label={label} className="border-t first:border-t-0">
			<h2 className="bg-muted/50 px-4 py-2 text-muted-foreground text-xs uppercase tracking-wide">
				{[label, ...shown.map(([count, kind]) => `${count} ${kind}`)].join(
					" · ",
				)}
			</h2>
			<ul>{children}</ul>
		</section>
	);
}

function shown(value: unknown): string {
	return value === null || value === undefined
		? "default"
		: displayValue(value);
}

function withUnit(value: unknown, unit: string | undefined): string {
	return typeof value === "number" && unit !== undefined
		? `${shown(value)} ${unit}`
		: shown(value);
}

function ValueChange({
	from,
	to,
	unit,
}: {
	from: unknown;
	to: unknown;
	unit?: string;
}) {
	const unitAfterTo = typeof to === "number" ? unit : undefined;
	const unitAfterFrom =
		unitAfterTo === undefined && typeof from === "number" ? unit : undefined;
	return (
		<span className="tabular-nums">
			<span className="text-destructive line-through">{shown(from)}</span>
			{unitAfterFrom !== undefined && ` ${unitAfterFrom}`}
			{" → "}
			<span className="text-success">{shown(to)}</span>
			{unitAfterTo !== undefined && ` ${unitAfterTo}`}
		</span>
	);
}

const COMPONENT_NAME = "w-56 shrink-0 truncate font-mono";

function TypeSection({
	project,
	name,
	token,
	typeName,
	units,
	changes,
}: {
	project: string;
	name: string;
	token: string;
	typeName: string;
	units: ReadonlyMap<string, string>;
	changes: ComponentTypeComparison;
}) {
	const componentLink = (component: string) => (
		<Link
			to="/projects/$project/networks/$name/components/$type"
			params={{ project, name, type: token }}
			className={cn(COMPONENT_NAME, "hover:underline")}
		>
			{component}
		</Link>
	);
	return (
		<Section
			label={typeName}
			counts={[
				[changes.added.length, "added"],
				[changes.removed.length, "removed"],
				[changes.changed.length, "changed"],
			]}
		>
			{changes.added.map((component) => (
				<li key={`added-${component.name}`} className={ROW}>
					<ChangeBadge kind="added" />
					{componentLink(component.name)}
					<span className="min-w-0 flex-1 text-muted-foreground">
						{Object.entries(component.body)
							.map(
								([field, value]) =>
									`${field} ${withUnit(value, units.get(field))}`,
							)
							.join(" · ")}
					</span>
				</li>
			))}
			{changes.removed.map((component) => (
				<li key={`removed-${component.name}`} className={ROW}>
					<ChangeBadge kind="removed" />
					<span className={COMPONENT_NAME}>{component.name}</span>
				</li>
			))}
			{changes.changed.map((component) => (
				<li key={`changed-${component.name}`} className={ROW}>
					<ChangeBadge kind="changed" />
					{componentLink(component.name)}
					<table className="min-w-0 flex-1">
						<tbody>
							{component.fields.map((change) => (
								<tr key={change.field}>
									<td className="w-56 py-0.5 pe-4 align-top">{change.field}</td>
									<td className="py-0.5">
										<ValueChange
											from={change.from}
											to={change.to}
											unit={units.get(change.field)}
										/>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</li>
			))}
		</Section>
	);
}

function TimeAxisSection({
	from,
	to,
}: {
	from: TimestepsSummary;
	to: TimestepsSummary;
}) {
	const rows: [string, unknown, unknown][] = [
		["timesteps", from.count, to.count],
		["first", from.first ?? "none", to.first ?? "none"],
		["last", from.last ?? "none", to.last ?? "none"],
	];
	const differing = rows.filter(([, before, after]) => before !== after);
	return (
		<Section label="Time axis" counts={[]}>
			<li className={ROW}>
				<ChangeBadge kind="changed" />
				<table className="min-w-0 flex-1">
					<tbody>
						{differing.length === 0 ? (
							<tr>
								<td className="w-56 py-0.5 pe-4">labels</td>
								<td className="py-0.5">
									differ, with the same count, first and last
								</td>
							</tr>
						) : (
							differing.map(([label, before, after]) => (
								<tr key={label}>
									<td className="w-56 py-0.5 pe-4">{label}</td>
									<td className="py-0.5">
										<ValueChange from={before} to={after} />
									</td>
								</tr>
							))
						)}
					</tbody>
				</table>
			</li>
		</Section>
	);
}

function SeriesSection({
	comparison,
	typeName,
}: {
	comparison: NetworkVersionComparison;
	typeName: (token: string) => string;
}) {
	const { added, removed, changed } = comparison.series;
	if (added.length + removed.length + changed.length === 0) {
		return null;
	}
	const label = (series: {
		type: string;
		component: string;
		attribute: string;
	}) => `${typeName(series.type)} ${series.component} ${series.attribute}`;
	const identity = (series: {
		type: string;
		component: string;
		attribute: string;
	}) => <span className="w-80 shrink-0 font-mono">{label(series)}</span>;
	const values = (length: number) => `${displayValue(length)} values`;
	return (
		<Section
			label="Input series"
			counts={[
				[added.length, "added"],
				[removed.length, "removed"],
				[changed.length, "changed"],
			]}
		>
			{added.map((series) => (
				<li key={`added-${label(series)}`} className={ROW}>
					<ChangeBadge kind="added" />
					{identity(series)}
					<span className="text-muted-foreground">{values(series.length)}</span>
				</li>
			))}
			{removed.map((series) => (
				<li key={`removed-${label(series)}`} className={ROW}>
					<ChangeBadge kind="removed" />
					{identity(series)}
					<span className="text-muted-foreground">{values(series.length)}</span>
				</li>
			))}
			{changed.map((series) => (
				<li key={`changed-${label(series)}`} className={ROW}>
					<ChangeBadge kind="changed" />
					{identity(series)}
					<span className="tabular-nums">
						<span className="text-destructive line-through">
							{displayValue(series.from_length)}
						</span>
						{" → "}
						<span className="text-success">
							{displayValue(series.to_length)}
						</span>{" "}
						values
					</span>
				</li>
			))}
		</Section>
	);
}
