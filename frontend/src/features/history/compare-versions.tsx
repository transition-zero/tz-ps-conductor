import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, linkOptions, useRouterState } from "@tanstack/react-router";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import { getCompareNetworkVersionsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	type ReactNode,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { DraftRecord } from "@/features/drafts/record";
import { CompareTable } from "@/features/history/compare-table";
import {
	COMPARE_BASE,
	COMPARE_GRID,
	COMPARE_VALUE,
	DRAFT_PICK,
} from "@/features/history/constants";
import { useCompareFramework } from "@/features/history/use-compare-framework";
import { useDraftComparison } from "@/features/history/use-draft-comparison";
import {
	countChanges,
	type Pair,
	sectionGroups,
} from "@/features/history/utils";
import { ReadFailed } from "@/features/networks/read-failed";
import { useNetworkStatusLabels } from "@/features/networks/use-network-status-labels";
import { isRetired } from "@/features/networks/utils";
import {
	type VersionHistoryPick,
	VersionHistoryToken,
} from "@/features/networks/version-history";
import { track } from "@/features/product-tips/track";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card, CardHeader, CardTitle } from "@/ui/card";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@/ui/empty";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronUp, X } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

// Between a link's parts, in place of a flex gap, so its underline runs unbroken.
const SPACE = "\u00a0";

function DraftReadout({ project, name }: { project: string; name: string }) {
	const { t } = useLingui();
	const word = t`Draft`;
	return (
		<>
			<VersionHistoryToken pick="B" />
			<Link
				to="/projects/$project/networks/$name"
				params={{ project, name }}
				aria-label={t`Open ${name} Draft`}
				className="flex min-w-0 items-center font-medium text-brand underline-offset-4 hover:underline focus-visible:underline"
			>
				<span className="truncate font-normal">{name}</span>
				<span className="flex shrink-0 items-center font-semibold">
					{SPACE}
					<span aria-hidden className="size-1.5 rounded-full bg-draft-mark" />
					{SPACE}
					{word}
				</span>
			</Link>
		</>
	);
}

function Readout({
	project,
	name,
	pick,
	version,
	current,
	loading,
	draft = false,
}: {
	project: string;
	name: string;
	pick: VersionHistoryPick;
	version: NetworkVersion | undefined;
	current: boolean;
	loading: boolean;
	draft?: boolean;
}) {
	const { t, i18n } = useLingui();
	const side = pick === "A" ? t`Base` : t`Compare`;
	const number = version && t`v${i18n.number(version.version_number)}`;
	const status = version?.status ?? "not_run";
	const described = useId();
	const words = useNetworkStatusLabels();
	return (
		<div
			className={cn(COMPARE_VALUE, pick === "A" && cn(COMPARE_BASE, "pe-6"))}
		>
			<dt className="mb-0.5 text-xs font-medium text-muted-foreground">
				{side}
			</dt>
			<dd className="flex h-6.5 min-w-0 items-center gap-2 text-sm">
				{loading ? (
					<Skeleton className="h-4 w-28 bg-foreground/8" />
				) : draft ? (
					<DraftReadout project={project} name={name} />
				) : version === undefined ? (
					<span className="text-muted-foreground">{t`Not picked`}</span>
				) : (
					<>
						<VersionHistoryToken pick={pick} status={status} />
						<Link
							{...(current
								? linkOptions({
										to: "/projects/$project/networks/$name",
										params: { project, name },
									})
								: linkOptions({
										to: "/projects/$project/networks/$name/versions/$version",
										params: { project, name, version: version.version_id },
									}))}
							aria-label={t`Open ${name} ${number}`}
							aria-describedby={described}
							className="flex min-w-0 items-center font-medium text-brand underline-offset-4 hover:underline focus-visible:underline"
						>
							<span className="truncate font-normal">{name}</span>
							<span className="shrink-0 font-semibold tabular-nums">
								{SPACE}
								{number}
							</span>
						</Link>
						<span id={described} hidden>
							{words[status]}
						</span>
					</>
				)}
			</dd>
		</div>
	);
}

// Two versions' ids name the same comparison for good.
export function compareVersionsQueryOptions(
	project: string,
	name: string,
	from: string,
	to: string,
) {
	return {
		...getCompareNetworkVersionsQueryOptions(project, name, { from, to }),
		staleTime: "static" as const,
	};
}

function CompareVersionsFailed({
	title,
	error,
	onRetry,
}: {
	title: string;
	error: unknown;
	onRetry: () => void;
}) {
	return (
		<ReadFailed
			title={title}
			error={error}
			onRetry={onRetry}
			className="gap-1 px-5 py-4"
		/>
	);
}

function HeaderButton({
	label,
	disabled,
	onClick,
	children,
}: {
	label: string;
	disabled?: boolean;
	onClick: (() => void) | null | undefined;
	children: ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={label}
						disabled={disabled || !onClick}
						onClick={() => onClick?.()}
					/>
				}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

export function CompareVersions({
	project,
	name,
	items,
	current,
	pair,
	error,
	onRetry,
	onPickAgain,
	listFailed,
	newer,
	older,
	onClose,
	draft,
	draftPickable,
}: {
	project: string;
	name: string;
	items: readonly NetworkVersion[] | undefined;
	current: string | undefined;
	pair: Pair;
	error: unknown;
	onRetry: () => void;
	onPickAgain: () => void;
	listFailed: boolean;
	newer: (() => void) | null;
	older: (() => void) | null;
	onClose?: () => void;
	draft?: DraftRecord;
	draftPickable?: boolean;
}) {
	const { t, i18n } = useLingui();
	const title = useId();
	const find = (id: string | null) =>
		id === DRAFT_PICK
			? undefined
			: items?.find((item) => item.version_id === id);
	const picked = pair.from !== null && pair.to !== null;
	const drafted = pair.to === DRAFT_PICK;
	const based = find(pair.from);
	const compared = find(pair.to);
	const stepping = based !== undefined && (compared !== undefined || drafted);
	const onlyVersion = items?.length === 1 && draftPickable !== true;
	const loading = items === undefined && !listFailed;
	const comparison = useQuery({
		...compareVersionsQueryOptions(
			project,
			name,
			pair.from ?? "",
			pair.to ?? "",
		),
		enabled: picked && pair.from !== DRAFT_PICK && !drafted,
	});
	// Only beside the Current it rests on: a Save in flight keeps the pick while Current
	// moves on, but the draft is no longer compared.
	const drafting = useDraftComparison(
		project,
		name,
		drafted ? draft : undefined,
		pair.from === current ? find(pair.from) : undefined,
	);
	const read = drafted
		? {
				data: drafting.data,
				isError: drafting.error !== null,
				error: drafting.error,
				refetch: drafting.retry,
			}
		: comparison;
	const shown = picked ? read.data : undefined;
	// A pair counts each time it is shown, so a pair picked again after another counts
	// again; a refetch of the one shown, or a draft's edit, does not.
	const shownPair =
		picked &&
		(drafted
			? drafting.data !== undefined
			: comparison.isSuccess && !comparison.isPlaceholderData)
			? `${pair.from}/${pair.to}`
			: undefined;
	const from = useRouterState({
		select: ({ location }) => location.state.compareFrom,
	});
	// Not a dependency: a pick moves the way in and the pair together, and only the pair
	// counts.
	const latestFrom = useRef(from);
	useEffect(() => {
		latestFrom.current = from;
	});
	useEffect(() => {
		if (shownPair === undefined) return;
		track("versions_compared", {
			pair: shownPair.endsWith(`/${DRAFT_PICK}`)
				? "draft_vs_base"
				: "two_versions",
			from: latestFrom.current,
		});
	}, [shownPair]);
	const registry = useCompareFramework(project, name, shown);
	const sections = useMemo(
		() => (shown === undefined ? [] : sectionGroups(shown)),
		[shown],
	);
	// Kept across pairs, so an open attribute stays open while the next pair reads.
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
	const toggle = (key: string) =>
		setOpen((before) => {
			const next = new Set(before);
			if (!next.delete(key)) next.add(key);
			return next;
		});
	const changes = shown === undefined ? 0 : countChanges(shown, sections);
	// The registry holds back only a pick's first table: a draft's edit that brings a
	// new type keeps the table in place while that type is described.
	const [drawn, setDrawn] = useState<string>();
	const pairKey = JSON.stringify([pair.from, pair.to]);
	const tabled =
		shown !== undefined && (!registry.pending || drawn === pairKey);
	const failed = !!error || read.isError || !!registry.error;
	const nextDrawn = tabled && !failed ? pairKey : picked ? drawn : undefined;
	if (nextDrawn !== drawn) setDrawn(nextDrawn);
	return (
		<Card
			aria-labelledby={title}
			aria-busy={
				!error &&
				(loading ||
					(picked &&
						((shown === undefined && !read.isError) ||
							(registry.pending && !registry.error))))
			}
			className="min-h-105 min-w-0 flex-1"
		>
			<CardHeader
				className={cn(
					"h-14 justify-start gap-2 pe-5",
					onClose ? "ps-3" : "ps-4",
				)}
			>
				{onClose && (
					<HeaderButton label={t`Back`} onClick={onClose}>
						<ArrowLeft />
					</HeaderButton>
				)}
				<CardTitle id={title} className="text-base">
					{t`Compare versions`}
				</CardTitle>
				{changes > 0 && (
					<span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">
						{t`${plural(changes, { one: "# change", other: "# changes" })}`}
					</span>
				)}
				{stepping && (
					// min-w-14 is the two size-7 arrows. Without it the label's full width is
					// the floor, and with min-w-0 the arrows can be squeezed over Close.
					<div className="ms-auto flex min-w-14 items-center">
						<span className="me-1.5 min-w-0 truncate text-sm text-muted-foreground tabular-nums">
							{compared === undefined
								? t`Compare Draft with v${i18n.number(based.version_number)}`
								: t`Compare v${i18n.number(compared.version_number)} with v${i18n.number(based.version_number)}`}
						</span>
						<HeaderButton label={t`Newer version`} onClick={newer}>
							<ChevronUp />
						</HeaderButton>
						<HeaderButton label={t`Older version`} onClick={older}>
							<ChevronDown />
						</HeaderButton>
					</div>
				)}
				{onClose && (
					<div className={cn("flex items-center", !stepping && "ms-auto")}>
						{stepping && (
							<span aria-hidden className="mx-2 h-5 w-px bg-border" />
						)}
						<HeaderButton label={t`Close`} onClick={onClose}>
							<X />
						</HeaderButton>
					</div>
				)}
			</CardHeader>
			<div className="border-b px-5 py-2">
				<div className="relative">
					<dl className={cn(COMPARE_GRID, "items-end")}>
						{(["A", "B"] as const).map((pick) => {
							const id = pick === "A" ? pair.from : pair.to;
							return (
								<Readout
									key={pick}
									project={project}
									name={name}
									pick={pick}
									version={find(id)}
									current={id === current}
									loading={loading}
									draft={pick === "B" && drafted}
								/>
							);
						})}
					</dl>
					<div
						aria-hidden
						className="absolute start-1/2 bottom-0 -ms-2 flex size-7 -translate-x-1/2 items-center justify-center text-muted-foreground lg:start-3/5"
					>
						<ArrowRight className="size-4 rtl:rotate-180" />
					</div>
				</div>
			</div>
			{error ? (
				<ReadFailed error={error} onRetry={onRetry} className="px-5 py-4" />
			) : !picked ? (
				items !== undefined && (
					<Empty className="flex-none gap-1 py-16">
						<EmptyHeader className="gap-1">
							<EmptyTitle className="font-semibold">
								{onlyVersion
									? t`This network has one version`
									: t`Pick two versions to compare`}
							</EmptyTitle>
							<EmptyDescription>
								{onlyVersion
									? t`Save a change or solve it to compare.`
									: t`Click two versions in Version history on the left.`}
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				)
			) : isRetired(read.error) ? (
				<Empty className="flex-none gap-3 py-16">
					<EmptyHeader className="gap-1">
						<EmptyTitle className="font-semibold">
							{t`One of these versions no longer exists.`}
						</EmptyTitle>
					</EmptyHeader>
					<EmptyContent>
						<Button variant="outline" size="sm" onClick={onPickAgain}>
							{t`Pick again`}
						</Button>
					</EmptyContent>
				</Empty>
			) : read.isError ? (
				<CompareVersionsFailed
					title={t`The comparison could not be read.`}
					error={read.error}
					onRetry={() => void read.refetch()}
				/>
			) : registry.error ? (
				<CompareVersionsFailed
					title={t`The component types could not be read.`}
					error={registry.error}
					onRetry={registry.retry}
				/>
			) : (
				tabled && (
					<CompareTable
						project={project}
						name={name}
						comparison={shown}
						sections={sections}
						current={current}
						declared={registry.declared}
						fieldsOf={registry.fieldsOf}
						open={open}
						onToggle={toggle}
						draft={drafted}
					/>
				)
			)}
		</Card>
	);
}
