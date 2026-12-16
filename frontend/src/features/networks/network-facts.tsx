import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions, notFound } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type {
	Network,
	NetworkStatus,
	Run,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSnapshotWeightingsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { createContext, type ReactNode, useContext, useState } from "react";
import { DraftEditsBadge } from "@/features/components/draft-edits-badge";
import { typeCounts } from "@/features/drafts/draft";
import { useDraftAccessOf } from "@/features/drafts/use-draft-access-of";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { EditTimeAxisDialog } from "@/features/networks/edit-time-axis-dialog";
import { EditWeightingsDialog } from "@/features/networks/edit-weightings-dialog";
import { ReadFailed } from "@/features/networks/read-failed";
import { timestepLabel } from "@/features/networks/time-axis/timesteps";
import { useNetworkStatusLabels } from "@/features/networks/use-network-status-labels";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import {
	componentRows,
	describeWeighting,
	isSameWeighting,
	typeLabel,
	weightingLabel,
	weightingNames,
} from "@/features/networks/utils";
import { RUN_STATUS_DOT } from "@/features/runs/run-status-dot";
import { useRunStatusLabels } from "@/features/runs/use-run-status-labels";
import {
	latestRunQueryOptions,
	liveOrLatest,
	recentRunsQueryOptions,
} from "@/features/runs/utils";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";
import { componentTypeLink, tabLinks } from "@/features/shell/tab-links";
import { isApiNotFound } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Blocks,
	CalendarClock,
	ChevronFirst,
	ChevronLast,
	ChevronRight,
	Clock,
	Copy,
	FolderOpen,
	GitCommitHorizontal,
	ListChecks,
	Weight,
} from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const ROW =
	"flex w-full items-center gap-3 rounded-lg px-2 py-1.25 text-start text-sm";
const LINK_ROW = "group/row transition-colors hover:bg-foreground/6";
const ROW_ICON = "size-4.5";
const ALL_COMPONENTS = "mt-0.5 py-1.75 font-medium text-foreground-secondary";
const ICON = "flex size-6 shrink-0 items-center justify-center";

const LabelColumnContext = createContext(false);

const OUTCOME_DOT: Record<NetworkStatus, string> = {
	succeeded: RUN_STATUS_DOT.succeeded,
	failed: RUN_STATUS_DOT.failed,
	invalid: RUN_STATUS_DOT.failed,
	infeasible: "bg-warning",
	not_run: "border border-dashed border-foreground-faint",
};

function Chevron({ shown }: { shown: boolean }) {
	return shown ? (
		<ChevronRight className="-ms-2 -me-1 size-3.5 shrink-0 text-foreground-faint opacity-0 transition-opacity group-hover/row:opacity-100" />
	) : (
		<span className="-ms-2 -me-1 w-3.5 shrink-0" />
	);
}

function Row({
	icon,
	label,
	value,
	link,
	onClick,
	muted = false,
	plainValue = false,
	className,
}: {
	icon: ReactNode;
	label: ReactNode;
	value: ReactNode;
	link?: LinkOptions;
	onClick?: () => void;
	muted?: boolean;
	// Keeps a linked row's value out of the link colour.
	plainValue?: boolean;
	className?: string;
}) {
	const linked = link !== undefined || onClick !== undefined;
	const labelColumn = useContext(LabelColumnContext);
	const body = (
		<>
			<span
				className={cn(
					ICON,
					muted ? "text-muted-foreground" : "text-foreground",
				)}
			>
				{icon}
			</span>
			<span
				className={cn("shrink-0 text-foreground", labelColumn && "min-w-28")}
			>
				{label}
			</span>{" "}
			<span
				className={cn(
					"ms-auto flex min-w-0 items-center justify-end gap-1.5 text-end tabular-nums",
					linked && !plainValue ? "text-brand" : "text-foreground-secondary",
				)}
			>
				{value}
			</span>
			<Chevron shown={link !== undefined || onClick !== undefined} />
		</>
	);
	if (onClick !== undefined)
		return (
			<button
				type="button"
				onClick={onClick}
				className={cn(ROW, LINK_ROW, className)}
			>
				{body}
			</button>
		);
	return link === undefined ? (
		<div className={cn(ROW, className)}>{body}</div>
	) : (
		<Link {...link} className={cn(ROW, LINK_ROW, className)}>
			{body}
		</Link>
	);
}

function Dot({ className }: { className: string }) {
	return (
		<span
			aria-hidden
			className={cn("size-1.75 shrink-0 rounded-full", className)}
		/>
	);
}

function Stamp({ label }: { label: string }) {
	const shown = timestepLabel(label);
	const [, date, time] =
		/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}.*)$/.exec(shown) ?? [];
	return time === undefined ? (
		<span className="truncate">{shown}</span>
	) : (
		<span className="truncate">
			{date}
			<span className="sr-only"> </span>
			<span className="ms-2.5 text-muted-foreground">{time}</span>
		</span>
	);
}

function ComponentRows({
	network,
	version,
	linked,
}: {
	network: Network;
	version?: string;
	linked: boolean;
}) {
	const { t, i18n } = useLingui();
	const { project, name } = network;
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	const counts = network.component_counts ?? {};
	const edits = typeCounts(
		useDraftRecord(project, name, version === undefined),
	);
	const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
	const links = tabLinks(project, name, version ?? null);
	const [expanded, setExpanded] = useState(false);
	const declared = types.isError ? undefined : types.data?.items;
	const rows =
		declared === undefined ? [] : componentRows(declared, counts, expanded);
	const hides =
		declared !== undefined &&
		componentRows(declared, counts).length <
			componentRows(declared, counts, true).length;
	const allComponents = (
		<>
			<span className={cn(ICON, "text-muted-foreground")}>
				<Blocks className="size-4" />
			</span>
			<span>{t`All components`}</span>{" "}
			<span className="ms-auto font-normal text-muted-foreground tabular-nums">
				{i18n.number(total)}
			</span>
			<Chevron shown={linked} />
		</>
	);
	return (
		<>
			{types.isError ? (
				<ReadFailed
					error={types.error}
					onRetry={() => void types.refetch()}
					className="p-2"
				/>
			) : (
				types.data === undefined && (
					<div className="flex flex-col gap-2 p-2">
						{["a", "b", "c", "d", "e"].map((key) => (
							<Skeleton key={key} className="h-5 w-full bg-foreground/8" />
						))}
					</div>
				)
			)}
			<ul aria-label={t`Components`} className="flex flex-col gap-0.5">
				{rows.map(({ token, glyph, count }) => (
					<li key={token}>
						<Row
							icon={<ComponentGlyph glyph={glyph} />}
							label={typeLabel(token)}
							value={
								<>
									{edits.has(token) && (
										<DraftEditsBadge count={edits.get(token) ?? 0} />
									)}
									{i18n.number(count)}
								</>
							}
							link={
								linked
									? componentTypeLink(project, name, version ?? null, token)
									: undefined
							}
							plainValue
						/>
					</li>
				))}
				<li>
					{linked ? (
						<Link
							{...links.components}
							className={cn(
								ROW,
								LINK_ROW,
								ALL_COMPONENTS,
								"hover:text-foreground",
							)}
						>
							{allComponents}
						</Link>
					) : (
						<div className={cn(ROW, ALL_COMPONENTS)}>{allComponents}</div>
					)}
				</li>
			</ul>
			{hides && (
				<Button
					variant="link"
					size="xs"
					onClick={() => setExpanded((shown) => !shown)}
				>
					{expanded ? t`Show fewer` : t`Show all types`}
				</Button>
			)}
		</>
	);
}

type Versions = ReturnType<typeof useNetworkVersions>;

function Failed({
	query,
}: {
	query: { error: unknown; refetch: () => unknown };
}) {
	return (
		<ReadFailed
			error={query.error}
			onRetry={() => void query.refetch()}
			className="items-end text-end"
		/>
	);
}

function VersionRow({
	network,
	versions,
}: {
	network: Network;
	versions: Versions;
}) {
	const { t, i18n } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { project, name } = network;
	const shown = versions.data?.items.find(
		(each) => each.version_id === network.version_id,
	);
	return (
		<Row
			icon={<GitCommitHorizontal className={ROW_ICON} />}
			label={t`Version`}
			value={
				versions.isError ? (
					<Failed query={versions} />
				) : versions.data === undefined ? (
					<Skeleton className="h-4 w-32 bg-foreground/8" />
				) : (
					shown && (
						<span className="truncate">
							{shown.title
								? t`v${i18n.number(shown.version_number)} · ${shown.title}`
								: t`v${i18n.number(shown.version_number)}`}
						</span>
					)
				)
			}
			link={
				!versions.isError && keepsNetworkHistory(capabilities.data)
					? {
							to: "/projects/$project/networks/$name/versions",
							params: { project, name },
							state: { compareFrom: "overview" },
						}
					: undefined
			}
		/>
	);
}

function LastSolveRow({
	network,
	version,
	versions,
	newestRun,
	linked,
}: {
	network: Network;
	version?: string;
	versions: Versions;
	newestRun: boolean;
	linked: boolean;
}) {
	const { t } = useLingui();
	const { project, name } = network;
	const newest = useQuery({
		...latestRunQueryOptions(project, name),
		enabled: version === undefined && newestRun,
	});
	const recent = useQuery({
		...recentRunsQueryOptions(project, name),
		enabled: version === undefined && !newestRun,
	});
	const latest = newestRun ? newest : recent;
	const failed = version === undefined && latest.isError;
	return (
		<Row
			icon={<ListChecks className={ROW_ICON} />}
			label={t`Last solve`}
			value={
				version !== undefined ? (
					<VersionOutcome status={network.status ?? "not_run"} />
				) : failed ? (
					<Failed query={latest} />
				) : latest.data === undefined ? (
					<Skeleton className="h-4 w-28 bg-foreground/8" />
				) : (
					<RunOutcome
						run={liveOrLatest(latest.data.items)}
						versions={versions}
					/>
				)
			}
			link={
				!linked || failed || version !== undefined
					? undefined
					: {
							to: "/projects/$project/networks/$name/solve",
							params: { project, name },
						}
			}
		/>
	);
}

function RunOutcome({ run, versions }: { run?: Run; versions: Versions }) {
	const { t, i18n } = useLingui();
	const words = useRunStatusLabels();
	if (run === undefined) return <VersionOutcome status="not_run" />;
	const word = words[run.status];
	const number = versions.data?.items.find(
		(each) => each.version_id === run.network?.version_id,
	)?.version_number;
	return (
		<>
			<Dot className={RUN_STATUS_DOT[run.status]} />
			<span className="truncate">
				{number === undefined ? word : t`${word} on v${i18n.number(number)}`}
			</span>
		</>
	);
}

function VersionOutcome({ status }: { status: NetworkStatus }) {
	const words = useNetworkStatusLabels();
	return (
		<>
			<Dot className={OUTCOME_DOT[status]} />
			<span>{words[status]}</span>
		</>
	);
}

function WeightingsRow({
	network,
	version,
	onEdit,
}: {
	network: Network;
	version?: string;
	onEdit?: () => void;
}) {
	const { t } = useLingui();
	const weightings = useQuery(
		getGetNetworkSnapshotWeightingsQueryOptions(
			network.project,
			network.name,
			version === undefined ? undefined : { version },
		),
	);
	if (isApiNotFound(weightings.error)) throw notFound();
	const label = t`Weightings`;
	const icon = <Weight className={ROW_ICON} />;
	if (weightings.data === undefined || weightings.isError)
		return (
			<li>
				<Row
					icon={icon}
					label={label}
					value={
						weightings.isError ? (
							<Failed query={weightings} />
						) : (
							<Skeleton className="h-4 w-36 bg-foreground/8" />
						)
					}
				/>
			</li>
		);
	const held = weightings.data.weightings;
	const kinds = weightingNames(held)
		.map((kind) => [kind, held[kind] ?? []] as const)
		.filter(([, values]) => values.length > 0);
	const [first] = kinds;
	if (first === undefined) return null;
	const shared = kinds.every(([, values]) => isSameWeighting(values, first[1]));
	return (
		<li>
			<Row
				icon={icon}
				label={label}
				onClick={onEdit}
				value={
					<span className="truncate">
						{shared ? describeWeighting(first[1]) : t`Differ by kind`}
					</span>
				}
			/>
			{!shared && (
				<ul className="flex flex-col gap-0.5 pb-1 text-sm">
					{kinds.map(([kind, values]) => (
						<li key={kind} className="flex items-center gap-3 ps-11 pe-2">
							<span className="text-muted-foreground">
								{weightingLabel(kind)}
							</span>{" "}
							<span className="ms-auto text-end text-foreground-secondary tabular-nums">
								{describeWeighting(values)}
							</span>
							<Chevron shown={false} />
						</li>
					))}
				</ul>
			)}
		</li>
	);
}

// `newestRun` reads only the newest run, as a networks table row's Last solve does, so
// a Quick look over the row shares its read rather than polling beside it. `compact`
// keeps the component box and the rows the Network details popover shows, none of
// them a link.
export function NetworkFacts({
	network,
	version,
	newestRun = false,
	compact = false,
	labelColumn = false,
}: {
	network: Network;
	version?: string;
	newestRun?: boolean;
	compact?: boolean;
	labelColumn?: boolean;
}) {
	const { t } = useLingui();
	const relative = useRelativeTime();
	const versions = useNetworkVersions(network.project, network.name);
	const { project } = network;
	const timesteps = network.timesteps ?? [];
	const first = timesteps[0];
	const last = timesteps[timesteps.length - 1];
	const copiedFrom = versions.data?.items[0]?.copied_from;
	const count = timesteps.length;
	const [editingAxis, setEditingAxis] = useState(false);
	// Undefined where no claim governs the network, as in Quick look.
	const access = useDraftAccessOf({ project, name: network.name });
	const reads = access === "reader";
	const edits =
		!compact &&
		version === undefined &&
		(access === undefined || access === "writer");
	const [editingWeightings, setEditingWeightings] = useState(false);
	if (reads && (editingAxis || editingWeightings)) {
		setEditingAxis(false);
		setEditingWeightings(false);
	}

	return (
		<LabelColumnContext value={labelColumn}>
			<div className="mx-1 rounded-inset bg-background p-1">
				<ComponentRows network={network} version={version} linked={!compact} />
			</div>
			{!compact && <div aria-hidden className="-mx-3 mt-4 border-t" />}
			<ul
				aria-label={t`Facts`}
				className={cn(
					"flex flex-col gap-0.5 px-1",
					compact ? "mt-1.5" : "mt-3",
				)}
			>
				{!compact && (
					<li>
						<Row
							icon={<FolderOpen className={ROW_ICON} />}
							label={t`Project`}
							value={<span className="truncate">{project}</span>}
							link={{ to: "/projects/$project", params: { project } }}
						/>
					</li>
				)}
				{copiedFrom && (
					<li>
						<Row
							icon={<Copy className={ROW_ICON} />}
							label={t`Copied from`}
							value={<span className="truncate">{copiedFrom.network}</span>}
							link={
								compact
									? undefined
									: {
											to: "/projects/$project/networks/$name/versions/$version",
											params: {
												project: copiedFrom.project,
												name: copiedFrom.network,
												version: copiedFrom.version_id,
											},
										}
							}
						/>
					</li>
				)}
				{!compact && (
					<li>
						<VersionRow network={network} versions={versions} />
					</li>
				)}
				<li>
					<Row
						icon={<CalendarClock className={ROW_ICON} />}
						label={t`Snapshots`}
						muted={count === 0}
						onClick={edits ? () => setEditingAxis(true) : undefined}
						value={
							count === 0 ? (
								version === undefined ? (
									t`Not set`
								) : (
									<span className="text-muted-foreground">{t`Not set`}</span>
								)
							) : (
								t`${plural(count, { one: "# snapshot", other: "# snapshots" })}`
							)
						}
					/>
				</li>
				{!compact && first !== undefined && last !== undefined && (
					<>
						<li>
							<Row
								icon={<ChevronFirst className={ROW_ICON} />}
								label={t`First snapshot`}
								value={<Stamp label={first} />}
							/>
						</li>
						<li>
							<Row
								icon={<ChevronLast className={ROW_ICON} />}
								label={t`Last snapshot`}
								value={<Stamp label={last} />}
							/>
						</li>
						<WeightingsRow
							network={network}
							version={version}
							onEdit={edits ? () => setEditingWeightings(true) : undefined}
						/>
					</>
				)}
				<li>
					<LastSolveRow
						network={network}
						version={version}
						versions={versions}
						newestRun={newestRun}
						linked={!compact}
					/>
				</li>
				<li>
					<Row
						icon={<Clock className={ROW_ICON} />}
						label={t`Last updated`}
						value={relative(network.updated_at)}
					/>
				</li>
			</ul>
			{edits && (
				<>
					<EditTimeAxisDialog
						network={network}
						open={editingAxis}
						onOpenChange={setEditingAxis}
					/>
					<EditWeightingsDialog
						network={network}
						open={editingWeightings}
						onOpenChange={setEditingWeightings}
					/>
				</>
			)}
		</LabelColumnContext>
	);
}
