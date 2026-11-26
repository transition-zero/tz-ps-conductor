import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type {
	GroupedValues,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	automaticResolution,
	Chart,
	type ChartWindow,
	timeQuery,
} from "@/components/chart";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { ReadFailed } from "@/features/networks/read-failed";
import { typeLabel } from "@/features/networks/utils";
import { ZOOM_PAUSE } from "@/features/visualisation/constants";
import { FormulaPanel } from "@/features/visualisation/formula-panel";
import { useNearViewport } from "@/features/visualisation/use-near-viewport";
import {
	type ChartSettings,
	type ChartView,
	captionOf,
	chartView,
	type Formula,
	limitTexts,
	valueQuery,
} from "@/features/visualisation/utils";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import { ChartColumn, SquareFunctionIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const HEIGHT = 280;

// Whether the answer already holds one point per snapshot across the window.
function covers(answer: GroupedValues | undefined, window: ChartWindow) {
	const time = answer?.time;
	return (
		time?.starts != null &&
		time.starts.length === time.limit &&
		time.offset <= window.offset &&
		time.offset + time.limit >= window.offset + window.length
	);
}

export interface ChartCardProps {
	project: string;
	name: string;
	network: Network;
	settings: ChartSettings;
	componentType?: { token: string; glyph: string };
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	readOnly?: boolean;
}

export function ChartCard({
	project,
	name,
	network,
	settings: given,
	componentType,
	carriers,
	readOnly = false,
}: ChartCardProps) {
	const { t, i18n } = useLingui();
	// shortcut: the applied formula lives only as long as the card; #2581's card list store keeps it.
	const [formula, setFormula] = useState<Formula>();
	const [editing, setEditing] = useState(false);
	const settings = useMemo(
		() => (formula ? { ...given, value: formula } : given),
		[given, formula],
	);
	const titleId = useId();
	const title = i18n._(settings.title);
	const period = network.timesteps ?? [];
	const overTime = settings.x === "time";
	const [cardRef, near] = useNearViewport<HTMLElement>();
	const [body, setBody] = useState<HTMLDivElement | null>(null);
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => {
		if (body === null) return;
		setWidth(body.getBoundingClientRect().width);
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setWidth(entry.contentRect.width);
		});
		observer.observe(body);
		return () => observer.disconnect();
	}, [body]);

	const [asked, setAsked] = useState<ChartWindow | null>(null);
	const noSnapshots = overTime && period.length === 0;
	const ready = near && !noSnapshots && (!overTime || width > 0);
	const request = (window: ChartWindow | null) =>
		valueQuery(
			settings,
			overTime
				? timeQuery(period, settings.resolution, window, width)
				: undefined,
		);
	const query = useQuery({
		...valuesQueryOptions(project, name, network, request(asked)),
		enabled: ready,
		placeholderData: keepPreviousData,
	});
	// The whole period, for the overview strip; the same query until a zoom.
	const whole = useQuery({
		...valuesQueryOptions(project, name, network, request(null)),
		enabled: ready && overTime,
	});

	const held = useRef(query.data);
	held.current = query.isPlaceholderData ? undefined : query.data;
	const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(pause.current), []);
	const onWindowChange = useCallback((window: ChartWindow | null) => {
		clearTimeout(pause.current);
		pause.current = setTimeout(() => {
			if (window === null || !covers(held.current, window)) setAsked(window);
		}, ZOOM_PAUSE);
	}, []);

	const view = useMemo(
		() => query.data && chartView(i18n, query.data, settings, period, carriers),
		[i18n, query.data, settings, period, carriers],
	);
	const silhouette = useMemo(
		() =>
			whole.data &&
			chartView(i18n, whole.data, settings, period, carriers).silhouette,
		[i18n, whole.data, settings, period, carriers],
	);

	const drawn = view && !query.isError && !view.empty ? view : undefined;
	// A zoom that fails or holds nothing keeps the last chart, and with it Reset zoom.
	const last = useRef<ChartView>(undefined);
	if (drawn) last.current = drawn;
	const kept = drawn ?? (asked === null ? undefined : last.current);
	const keptTime = kept?.time;
	const resolution =
		!keptTime?.starts || keptTime.starts.length === keptTime.limit
			? "as-modelled"
			: settings.resolution === "automatic"
				? automaticResolution(
						period,
						{ offset: keptTime.offset, length: keptTime.limit },
						width,
					)
				: settings.resolution;

	const problem = problemOf(query.error);
	let state: ReactNode = null;
	if (noSnapshots)
		state = (
			<ChartCardState title={t`Nothing to chart`}>
				{t`This network has no snapshots.`}
			</ChartCardState>
		);
	else if (view?.empty && !query.isError)
		state = (
			<ChartCardState title={t`Nothing to chart`}>
				{t`No component gives this formula a value.`}
			</ChartCardState>
		);
	else if (problem?.type === "/problems/query-too-large")
		state = (
			<ChartCardState title={t`Too much data`}>
				{problem.detail} {t`Narrow the formula with a selection.`}
			</ChartCardState>
		);
	else if (problem?.type === "/problems/invalid-derived-values")
		state = (
			<ChartCardState title={t`This formula could not be worked out`}>
				{problem.detail}
			</ChartCardState>
		);
	else if (query.isError)
		state = (
			<div className="flex min-h-64 items-center justify-center">
				<ReadFailed
					error={query.error}
					onRetry={() => void query.refetch()}
					className="items-center text-center"
				/>
			</div>
		);
	else if (!kept)
		state = (
			<div
				role="status"
				aria-label={t`Loading ${title}`}
				className="flex h-70 flex-col gap-3"
			>
				<Skeleton className="w-full flex-1 bg-foreground/8" />
				<Skeleton className="h-3 w-1/2 bg-foreground/8" />
			</div>
		);

	const count = network.component_counts?.[componentType?.token ?? ""];
	return (
		<section
			ref={cardRef}
			aria-labelledby={titleId}
			className="flex min-w-0 flex-col rounded-xl border bg-card"
		>
			<header className="flex min-w-0 items-center gap-2 border-b px-4 py-2.5 text-sm">
				{componentType && (
					<>
						<ComponentGlyph glyph={componentType.glyph} />
						<span className="shrink-0 font-medium">
							{typeLabel(componentType.token)}
						</span>
						{count !== undefined && (
							<span className="shrink-0 text-muted-foreground tabular-nums">
								{i18n.number(count)}
							</span>
						)}
						<span aria-hidden className="text-muted-foreground">
							/
						</span>
					</>
				)}
				<h2 id={titleId} className="min-w-0 truncate font-medium">
					{title}
				</h2>
				<Button
					variant="ghost"
					size="xs"
					className="ms-auto"
					onClick={() => setEditing(true)}
				>
					<SquareFunctionIcon />
					{t`Edit formula`}
				</Button>
				<FormulaPanel
					project={project}
					name={name}
					open={editing}
					formula={settings.value}
					readOnly={readOnly}
					onOpenChange={setEditing}
					onApply={setFormula}
				/>
			</header>
			<div
				ref={setBody}
				data-slot="chart-card-body"
				className="flex min-w-0 flex-col gap-2 p-4"
			>
				{kept ? (
					<Chart
						type={settings.type}
						title={title}
						{...kept.props}
						height={kept.props.facets ? undefined : HEIGHT}
						period={overTime ? period : undefined}
						silhouette={overTime ? silhouette : undefined}
						onWindowChange={overTime ? onWindowChange : undefined}
					/>
				) : (
					state
				)}
				{kept && state}
				{kept && (
					<div className="flex min-w-0 flex-col gap-0.5 text-muted-foreground text-xs">
						{limitTexts(i18n, kept.keys).map((line) => (
							<span key={line}>{line}</span>
						))}
						<p
							className="truncate"
							title={captionOf(i18n, settings, resolution)}
						>
							{captionOf(i18n, settings, resolution)}
						</p>
					</div>
				)}
			</div>
		</section>
	);
}

function ChartCardState({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}) {
	return (
		<Empty className="min-h-64">
			<EmptyHeader>
				<EmptyMedia>
					<ChartColumn className="size-5 text-muted-foreground" />
				</EmptyMedia>
				<EmptyTitle>{title}</EmptyTitle>
				<EmptyDescription>{children}</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}
