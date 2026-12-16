import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
	Link,
	type LinkOptions,
	linkOptions,
	notFound,
} from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type {
	CopiedFrom,
	Network,
	NetworkVersion,
	NetworkVersionStatus,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { type ComponentProps, type ReactNode, useId } from "react";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import {
	CHANGES_REVEAL,
	CHANGES_SLOT,
	RESTORE_SLOT,
	ROW_ACTIONS_SLOT,
} from "@/features/history/constants";
import { changesLink, changesPair } from "@/features/history/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { RestoreRowButton } from "@/features/networks/restore-row-button";
import { useNetworkStatusLabels } from "@/features/networks/use-network-status-labels";
import { useNetworkVersions } from "@/features/networks/use-network-versions";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";
import { tabLinks } from "@/features/shell/tab-links";
import { isApiNotFound } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/ui/card";
import { ArrowRight } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const NEWEST = 3;
const AROUND = 2;

const MARK: Record<NetworkVersionStatus, string> = {
	succeeded: "fill-success",
	failed: "fill-destructive",
	invalid: "fill-destructive",
	infeasible: "fill-warning",
	not_run: "fill-card stroke-muted-foreground",
};

export type VersionHistoryPick = "A" | "B";

export type VersionHistoryRing = "shown" | "current";

function useRailLabel(
	status: NetworkVersionStatus,
	ring: VersionHistoryRing | undefined,
	pick: VersionHistoryPick | undefined,
) {
	const { t } = useLingui();
	const word = useNetworkStatusLabels()[status];
	const sides = { A: t`Base`, B: t`Compare` };
	const rings = { shown: t`version shown`, current: t`current version` };
	return [
		word,
		...(pick === undefined ? [] : [sides[pick]]),
		...(ring === undefined ? [] : [rings[ring]]),
	].join(", ");
}

export function VersionHistoryToken({
	pick,
	status = "not_run",
	...props
}: {
	pick: VersionHistoryPick;
	status?: NetworkVersionStatus;
} & ComponentProps<"svg">) {
	return (
		<svg
			aria-hidden
			width={18}
			height={18}
			viewBox="0 0 18 18"
			className="block shrink-0 overflow-visible"
			{...props}
		>
			<circle cx={9} cy={9} r={9} className="fill-brand" />
			<text
				x={9}
				y={9}
				textAnchor="middle"
				dominantBaseline="central"
				fontSize={11.5}
				fontWeight={600}
				className="fill-brand-foreground"
			>
				{pick}
			</text>
			{status !== "not_run" && (
				<>
					<circle cx={18.5} cy={14.5} r={5} className="fill-card" />
					<circle cx={18.5} cy={14.5} r={3.5} className={MARK[status]} />
				</>
			)}
		</svg>
	);
}

export interface RailLanes {
	lane: number;
	count: number;
	above: number[];
	below: number[];
	joining: number[];
	// The lane a draft's dashed line runs down: above this row's dot, and below it too
	// where `below` says so. `accent` draws it as the line joining A and B.
	draft?: { lane: number; below: boolean; accent?: boolean };
}

function singleLane(top: boolean, bottom: boolean): RailLanes {
	return {
		lane: 0,
		count: 1,
		above: top ? [0] : [],
		below: bottom ? [0] : [],
		joining: [],
	};
}

const LANE_WIDTH = 20;

const laneX = (lane: number) => 15 + lane * LANE_WIDTH;

export function VersionHistoryRail({
	status,
	label,
	ring,
	pick,
	lanes,
	height,
	accentTop = false,
	accentBottom = false,
	draftMark = false,
}: {
	status: NetworkVersionStatus;
	label?: string;
	ring?: VersionHistoryRing;
	pick?: VersionHistoryPick;
	lanes: RailLanes;
	height: number;
	accentTop?: boolean;
	accentBottom?: boolean;
	draftMark?: boolean;
}) {
	const cut = pick !== undefined ? 9 : ring !== undefined ? 8 : 0;
	const middle = height / 2;
	const own = laneX(lanes.lane);
	const line = (accent: boolean, drafted = false) =>
		drafted && lanes.draft?.accent === true
			? { className: "stroke-brand", strokeWidth: 2 }
			: drafted
				? {
						className: "stroke-draft-mark",
						strokeWidth: 1.25,
						strokeDasharray: "3 2.5",
					}
				: accent
					? { className: "stroke-brand", strokeWidth: 2 }
					: { className: "stroke-border-strong", strokeWidth: 1.25 };
	const drafted = lanes.draft?.lane;
	return (
		<svg
			role="img"
			aria-label={label}
			aria-hidden={label === undefined}
			data-lane={lanes.lane}
			width={30 + (lanes.count - 1) * LANE_WIDTH}
			height={height}
			viewBox={`0 0 ${30 + (lanes.count - 1) * LANE_WIDTH} ${height}`}
			className="block shrink-0 overflow-visible"
		>
			{lanes.above.map((lane) => (
				<line
					key={`a${lane}`}
					data-line="above"
					data-lane={lane}
					x1={laneX(lane)}
					y1={0}
					x2={laneX(lane)}
					y2={lane === lanes.lane ? middle - cut : middle}
					{...line(lane === lanes.lane && accentTop, lane === drafted)}
				/>
			))}
			{lanes.below.map((lane) => (
				<line
					key={`b${lane}`}
					data-line="below"
					data-lane={lane}
					x1={laneX(lane)}
					y1={lane === lanes.lane ? middle + cut : middle}
					x2={laneX(lane)}
					y2={height}
					{...line(
						lane === lanes.lane && accentBottom,
						lane === drafted && lanes.draft?.below === true,
					)}
				/>
			))}
			{lanes.joining.map((lane) => {
				const reach = Math.hypot(own - laneX(lane), middle);
				const stop = (cut / reach) * (own - laneX(lane));
				const drop = (cut / reach) * middle;
				return (
					<line
						key={`j${lane}`}
						data-line="join"
						data-lane={lane}
						x1={laneX(lane)}
						y1={0}
						x2={own - stop}
						y2={middle - drop}
						{...line(false, lane === drafted)}
					/>
				);
			})}
			{draftMark && pick === undefined ? (
				<rect
					x={own - 2}
					y={middle - 7}
					width={4}
					height={14}
					rx={2}
					className="fill-draft-mark"
				/>
			) : pick === undefined ? (
				<>
					<circle
						cx={own}
						cy={middle}
						r={status === "not_run" ? 3 : 3.5}
						strokeWidth={1.25}
						className={MARK[status]}
					/>
					{ring !== undefined && (
						<circle
							cx={own}
							cy={middle}
							r={6.5}
							fill="none"
							strokeWidth={1.5}
							className="stroke-foreground-secondary"
						/>
					)}
				</>
			) : (
				<VersionHistoryToken
					pick={pick}
					status={status}
					x={own - 9}
					y={middle - 9}
				/>
			)}
		</svg>
	);
}

function isToday(date: Date) {
	return date.toDateString() === new Date().toDateString();
}

const ROW =
	"flex w-full items-center gap-1.5 ps-2 pe-3.5 text-start transition-colors group-hover/row:bg-foreground/6";

export function VersionHistoryRow({
	version,
	ring,
	lanes,
	note,
	actionSlot = CHANGES_SLOT,
	...mode
}: {
	version: NetworkVersion;
	ring?: VersionHistoryRing;
	lanes: RailLanes;
	note?: string;
	/** The width `action` is given, as one of the slot classes. */
	actionSlot?: string;
} & (
	| { link: LinkOptions; action?: ReactNode }
	| {
			pick?: VersionHistoryPick;
			accentTop: boolean;
			accentBottom: boolean;
			onPick: () => void;
			action?: ReactNode;
	  }
)) {
	const { t, i18n } = useLingui();
	const at = new Date(version.created_at);
	const status = version.status ?? "not_run";
	const pick = "link" in mode ? undefined : mode.pick;
	const state = useRailLabel(status, ring, pick);
	const word = useNetworkStatusLabels()[status];
	const number = t`v${i18n.number(version.version_number)}`;
	const date = isToday(at)
		? i18n.date(at, { hour: "2-digit", minute: "2-digit" })
		: i18n.date(at, { day: "numeric", month: "short" });
	const side = pick === "A" ? t`Base` : pick === "B" ? t`Compare` : undefined;
	const current = ring === "current";
	const description =
		side === undefined
			? current
				? t`${word}, current version, ${date}`
				: t`${word}, ${date}`
			: current
				? t`${word}, ${side}, current version, ${date}`
				: t`${word}, ${side}, ${date}`;
	const rowHeight = note === undefined ? "h-9" : "h-12";
	const described = useId();
	const place = i18n.number(lanes.lane + 1);
	const lane = lanes.lane === 0 ? undefined : t`lane ${place}`;
	const noted = [description, note, lane]
		.filter((part) => part !== undefined)
		.join(", ");
	const content = (
		<>
			<VersionHistoryRail
				status={status}
				label={state}
				ring={ring}
				lanes={lanes}
				height={note === undefined ? 36 : 48}
				{...("link" in mode
					? {}
					: {
							pick,
							accentTop: mode.accentTop,
							accentBottom: mode.accentBottom,
						})}
			/>
			{/* The {" "} between parts draw nothing in a flex box, but without them the
			    accessibility audit reads "v1" and the title as one word, which the
			    button's aria-label then fails to contain. */}
			<span className="min-w-8.5 shrink-0 text-sm text-muted-foreground tabular-nums">
				{number}
			</span>{" "}
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-sm text-foreground">
					{version.title}
				</span>{" "}
				{note !== undefined && (
					<span className="truncate text-xs text-muted-foreground">{note}</span>
				)}
			</span>{" "}
			{mode.action !== undefined && <span aria-hidden className={actionSlot} />}
			<span className="w-13 shrink-0 text-end text-sm text-muted-foreground tabular-nums">
				{date}
			</span>
		</>
	);
	return (
		<li className="group/row relative">
			{"link" in mode ? (
				<Link {...mode.link} className={cn(ROW, rowHeight)}>
					{content}
				</Link>
			) : (
				<>
					<button
						type="button"
						// Every visible part, in order, so a voice command naming any of them reaches the row.
						aria-label={[number, version.title, note, date]
							.filter((part) => part !== undefined)
							.join(", ")}
						aria-describedby={described}
						aria-pressed={pick !== undefined}
						onClick={mode.onPick}
						className={cn(ROW, rowHeight)}
					>
						{content}
					</button>
					<span id={described} hidden>
						{noted}
					</span>
				</>
			)}
			{mode.action !== undefined && (
				<div
					className={cn(
						"absolute end-18 top-1/2 flex -translate-y-1/2 items-center gap-1.5",
						CHANGES_REVEAL,
					)}
				>
					{mode.action}
				</div>
			)}
		</li>
	);
}

function CopiedFromLine({ source }: { source: CopiedFrom }) {
	const { t, i18n } = useLingui();
	const shown = useQuery(
		getGetNetworkVersionQueryOptions(
			source.project,
			source.network,
			source.version_id,
		),
	);
	return (
		<div className="flex min-w-0 items-center border-b px-3.5 py-2 text-sm text-muted-foreground">
			<span className="shrink-0 whitespace-pre">{t`Copied from`} </span>
			<Link
				to="/projects/$project/networks/$name/versions/$version"
				params={{
					project: source.project,
					name: source.network,
					version: source.version_id,
				}}
				className="min-w-0 truncate text-foreground-secondary underline-offset-4 hover:text-foreground hover:underline"
			>
				{source.network}
			</Link>
			{shown.data !== undefined && (
				<span className="ms-1 inline-flex h-4.25 shrink-0 items-center rounded-sm bg-foreground/6 px-1 text-xs leading-none font-medium text-foreground-secondary tabular-nums">
					{t`v${i18n.number(shown.data.version_number)}`}
				</span>
			)}
		</div>
	);
}

function Count({ total, shown }: { total: number; shown: number }) {
	const { t, i18n } = useLingui();
	return total > shown
		? t`${i18n.number(total - shown)} more · ${plural(total, { one: "# version", other: "# versions" })}`
		: t`${plural(total, { one: "# version", other: "# versions" })}`;
}

export function VersionHistory({
	network,
	version,
}: {
	network: Network;
	version?: string;
}) {
	const { t, i18n } = useLingui();
	const { project, name } = network;
	const canWrite = useDraftAccess() === "writer";
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const versions = useNetworkVersions(project, name);
	const latest = useQuery(getGetNetworkQueryOptions(project, name));
	if (isApiNotFound(latest.error)) throw notFound();
	if (!keepsNetworkHistory(capabilities.data)) return null;
	const { history } = tabLinks(project, name, null);
	const items = versions.data?.items ?? [];
	const viewed = items.findIndex((item) => item.version_id === version);
	const start = viewed === -1 ? items.length - NEWEST : viewed - AROUND;
	const end = viewed === -1 ? items.length : viewed + AROUND + 1;
	const rows = items.slice(Math.max(start, 0), end).reverse();
	const newerHidden = end < items.length;
	const olderHidden = start > 0;
	const copiedFrom = items[0]?.copied_from;

	return (
		<Card>
			<CardHeader>
				<CardTitle>{t`Version history`}</CardTitle>
				<CardAction>
					<Link
						{...history}
						search={version === undefined ? {} : { version }}
						className="inline-flex items-center gap-1 text-sm font-medium whitespace-nowrap text-brand underline-offset-4 hover:underline"
					>
						{t`Open history`}
						<ArrowRight className="size-3.5" />
					</Link>
				</CardAction>
			</CardHeader>
			{versions.isError ? (
				<CardContent>
					<ReadFailed
						error={versions.error}
						onRetry={() => void versions.refetch()}
					/>
				</CardContent>
			) : versions.data === undefined ? (
				<>
					<div className="flex flex-col gap-4 px-3.5 py-3.5">
						{["a", "b", "c"].map((key) => (
							<Skeleton key={key} className="h-5 w-full bg-foreground/8" />
						))}
					</div>
					<CardFooter className="py-1.5">
						<Skeleton className="h-4 w-32 bg-foreground/8" />
					</CardFooter>
				</>
			) : (
				<>
					{copiedFrom && <CopiedFromLine source={copiedFrom} />}
					<ol
						aria-label={
							version === undefined ? t`Newest versions` : t`Versions`
						}
						className="flex flex-col py-1"
					>
						{rows.map((row, index) => {
							const current = row.version_id === latest.data?.version_id;
							const changes = current
								? null
								: changesPair(items, row.version_id);
							// Only once the network read answers; before that no row is the
							// current one, and a restore of the current version writes a copy.
							const canRestore =
								canWrite && latest.data !== undefined && !current;
							const number = i18n.number(row.version_number);
							const title = row.title;
							return (
								<VersionHistoryRow
									key={row.version_id}
									version={row}
									ring={
										(
											version === undefined
												? current
												: row.version_id === version
										)
											? "shown"
											: undefined
									}
									lanes={singleLane(
										index > 0 || newerHidden,
										index < rows.length - 1 || olderHidden,
									)}
									actionSlot={
										!canRestore
											? CHANGES_SLOT
											: changes === null
												? RESTORE_SLOT
												: ROW_ACTIONS_SLOT
									}
									action={
										changes === null && !canRestore ? undefined : (
											<>
												{canRestore && (
													<RestoreRowButton
														project={project}
														name={name}
														version={row}
														origin="overview-row"
													/>
												)}
												{changes !== null && (
													<Link
														{...changesLink(project, name, changes, "overview")}
														aria-label={t`Changes in v${number}, ${title}`}
														// cn, because buttonVariants alone leaves the base's
														// border-transparent beside the variant's border colour.
														className={cn(
															buttonVariants({
																variant: "outline",
																size: "xs",
															}),
														)}
													>
														{t`Changes`}
													</Link>
												)}
											</>
										)
									}
									link={
										current
											? linkOptions({
													to: "/projects/$project/networks/$name",
													params: { project, name },
													activeOptions: { exact: true },
												})
											: linkOptions({
													to: "/projects/$project/networks/$name/versions/$version",
													params: {
														project,
														name,
														version: row.version_id,
													},
													activeOptions: { exact: true },
												})
									}
								/>
							);
						})}
					</ol>
					<CardFooter className="py-1.5 text-sm">
						<span className="min-w-0 flex-1 truncate">
							<Count total={items.length} shown={rows.length} />
						</span>
					</CardFooter>
				</>
			)}
		</Card>
	);
}
