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
import { Chart, type ChartWindow, timeQuery } from "@/components/chart";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { ReadFailed } from "@/features/networks/read-failed";
import { useRefreshRetired } from "@/features/networks/use-refresh-retired";
import { typeLabel } from "@/features/networks/utils";
import { ZOOM_PAUSE } from "@/features/visualisation/constants";
import { useNearViewport } from "@/features/visualisation/use-near-viewport";
import {
	answeredResolution,
	type ChartSettings,
	type ChartView,
	captionOf,
	chartView,
	limitTexts,
	valueQuery,
} from "@/features/visualisation/utils";
import { valuesQueryOptions } from "@/features/visualisation/values-query";
import { problemOf } from "@/lib/errors";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import { ChartColumn } from "@/ui/icons";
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
	/** The current version rather than an earlier one, which a retirement moves on. */
	current: boolean;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
}

export function ChartCard({
	project,
	name,
	network,
	settings,
	componentType,
	carriers,
	current,
}: ChartCardProps) {
	const { t, i18n } = useLingui();
	const titleId = useId();
	const title = i18n._(settings.title);
	const period = network.timesteps ?? [];
	const overTime = settings.x === "time";
	const [cardRef, near] = useNearViewport<HTMLElement>();
	const [body, setBody] = useState<HTMLDivElement | null>(null);
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => {
		if (body === null) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry) setWidth(entry.contentRect.width);
		});
		observer.observe(body);
		return () => observer.disconnect();
	}, [body]);

	const [asked, setAsked] = useState<ChartWindow | null>(null);
	const [shown, setShown] = useState<ChartWindow | null>(null);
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
		placeholderData: keepPreviousData,
	});

	const held = useRef(query.data);
	held.current = query.isPlaceholderData ? undefined : query.data;
	const pause = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(pause.current), []);
	const onWindowChange = useCallback((window: ChartWindow | null) => {
		setShown(window);
		clearTimeout(pause.current);
		pause.current = setTimeout(() => {
			if (window === null || !covers(held.current, window)) setAsked(window);
		}, ZOOM_PAUSE);
	}, []);

	const view = useMemo(
		() => query.data && chartView(i18n, query.data, settings, period, carriers),
		[i18n, query.data, settings, period, carriers],
	);
	const wholeView = useMemo(
		() => whole.data && chartView(i18n, whole.data, settings, period, carriers),
		[i18n, whole.data, settings, period, carriers],
	);
	const refreshing = useRefreshRetired(project, name, current, query.error);
	const error = refreshing ? null : query.error;

	const drawn = view && error === null && !view.empty ? view : undefined;
	// A zoom that fails or holds nothing keeps the last chart, and with it Reset zoom.
	const last = useRef<ChartView>(undefined);
	if (drawn) last.current = drawn;
	const kept = drawn ?? (asked === null ? undefined : last.current);
	// A window beyond the slice held draws from the whole period until its own slice lands.
	const target = shown ?? { offset: 0, length: period.length };
	const slice = kept?.time;
	const beyond =
		slice != null &&
		(slice.offset > target.offset ||
			slice.offset + slice.limit < target.offset + target.length);
	const chart = near ? ((beyond ? wholeView : undefined) ?? kept) : undefined;
	const resolution = useMemo(
		() => answeredResolution(period, chart?.time),
		[period, chart?.time],
	);

	const problem = problemOf(error);
	let state: ReactNode = null;
	if (!near) state = <ChartCardLoading title={title} />;
	else if (noSnapshots)
		state = (
			<ChartCardState title={t`Nothing to chart`}>
				{t`This network has no snapshots.`}
			</ChartCardState>
		);
	else if (view?.empty && error === null)
		state = (
			<ChartCardState title={t`Nothing to chart`}>
				{t`No component gives this formula a value.`}
			</ChartCardState>
		);
	else if (problem?.type === "/problems/query-too-large")
		state = (
			<ChartCardState title={t`Too much data`}>
				<p>{problem.detail}</p>
				<p>{t`Narrow the formula with a selection.`}</p>
			</ChartCardState>
		);
	else if (problem?.type === "/problems/invalid-derived-values")
		state = (
			<ChartCardState title={t`This formula could not be worked out`}>
				{problem.detail}
			</ChartCardState>
		);
	else if (error !== null)
		state = (
			<ChartCardState>
				<ReadFailed
					error={error}
					onRetry={() => void query.refetch()}
					className="items-center"
				/>
			</ChartCardState>
		);
	else if (!chart) state = <ChartCardLoading title={title} />;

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
			</header>
			<div
				ref={setBody}
				data-slot="chart-card-body"
				className="flex min-w-0 flex-col gap-2 p-4"
			>
				{chart ? (
					<Chart
						type={settings.type}
						title={title}
						{...chart.props}
						height={chart.props.facets ? undefined : HEIGHT}
						period={overTime ? period : undefined}
						silhouette={overTime ? wholeView?.silhouette : undefined}
						onWindowChange={overTime ? onWindowChange : undefined}
					/>
				) : (
					state
				)}
				{chart && state}
				{chart && (
					<div className="flex min-w-0 flex-col gap-0.5 text-muted-foreground text-xs">
						{limitTexts(i18n, chart.keys).map((line) => (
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

function ChartCardLoading({ title }: { title: string }) {
	const { t } = useLingui();
	return (
		<div
			role="status"
			aria-label={t`Loading ${title}`}
			className="flex h-70 flex-col gap-3"
		>
			<Skeleton className="w-full flex-1 bg-foreground/8" />
			<Skeleton className="h-3 w-1/2 bg-foreground/8" />
		</div>
	);
}

function ChartCardState({
	title,
	children,
}: {
	title?: string;
	children: ReactNode;
}) {
	return (
		<Empty className="min-h-64">
			<EmptyHeader>
				<EmptyMedia>
					<ChartColumn className="size-5 text-muted-foreground" />
				</EmptyMedia>
				{title && <EmptyTitle>{title}</EmptyTitle>}
				<EmptyDescription>{children}</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}
