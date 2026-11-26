import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactElement, useMemo } from "react";
import type { DraftRow } from "@/features/drafts/draft";
import { seriesPart } from "@/features/drafts/record";
import {
	editedSeries,
	extendedFloat,
	fallbackOf,
	type SeriesAddress,
	seriesAt,
} from "@/features/drafts/series-draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { SeriesChart } from "@/features/series/series-chart";
import {
	seriesQueryOptions,
	seriesStatistics,
} from "@/features/series/series-read";
import { shownNumber } from "@/lib/format-number";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/ui/hover-card";
import { Skeleton } from "@/ui/skeleton";

export interface SeriesCardContext {
	project: string;
	network: string;
	// The version the grid shows, which the card reads at.
	version: string;
	// Set on an earlier version, which has no draft.
	earlier: boolean;
	// The component type's url token.
	type: string;
	// The network's time axis, which a series only the draft holds runs along.
	timesteps: readonly string[];
}

export interface SeriesHoverCardProps {
	context: SeriesCardContext;
	field: FieldDescription;
	row: DraftRow;
	// The series' length at the shown version; undefined for a series only the draft holds.
	savedSteps: number | undefined;
	// The chip, which the card opens from on hover and on focus.
	children: ReactElement;
}

const OPEN_DELAY = 350;

const asNumber = (value: ExtendedFloat | undefined) =>
	value === undefined ? Number.NaN : Number(value);

/** Opens a preview of one series from its chip; it reads the series only once open. */
export function SeriesHoverCard({
	context,
	field,
	row,
	savedSteps,
	children,
}: SeriesHoverCardProps) {
	return (
		<HoverCard>
			<HoverCardTrigger delay={OPEN_DELAY} render={children} />
			<HoverCardContent side="bottom" align="start" className="w-70 p-4">
				<SeriesCard
					context={context}
					field={field}
					row={row}
					savedSteps={savedSteps}
				/>
			</HoverCardContent>
		</HoverCard>
	);
}

function SeriesCard({
	context,
	field,
	row,
	savedSteps,
}: Omit<SeriesHoverCardProps, "children">) {
	const { t, i18n } = useLingui();
	const { project, network, version, earlier, type, timesteps } = context;
	const output = field.is_output;
	const component = row.key;
	const read = useQuery({
		...seriesQueryOptions({
			project,
			network,
			type,
			attribute: field.name,
			component,
			version,
			steps: savedSteps ?? 0,
			output,
		}),
		enabled: savedSteps !== undefined,
	});
	const record = useDraftRecord(project, network, !(earlier || output));
	const draft = useMemo(() => {
		const part = seriesPart(record);
		const at: SeriesAddress = { type, attribute: field.name, component };
		const cells = seriesAt(part?.changes, at);
		const values = seriesAt(part?.values, at);
		return cells === undefined && values === undefined
			? undefined
			: { cells, values };
	}, [record, type, field.name, component]);
	const saved = read.data?.values;
	const labels =
		read.data?.timesteps ?? (savedSteps === undefined ? timesteps : undefined);
	const shown = useMemo(() => {
		if (labels === undefined) return undefined;
		if (draft === undefined) return saved ?? [];
		const under =
			draft.values === undefined
				? saved
				: Array.from(draft.values, extendedFloat);
		return editedSeries(
			under,
			under?.length ?? labels.length,
			fallbackOf(field, (row.saved ?? row.body)[field.name]),
			draft.cells ?? {},
		);
	}, [labels, draft, saved, field, row]);
	const statistics = useMemo(
		() => (shown === undefined ? undefined : seriesStatistics(shown)),
		[shown],
	);
	const chartSeries = useMemo(
		() => [
			{
				label: field.name,
				...(saved !== undefined && {
					saved: Float64Array.from(saved, asNumber),
				}),
				...(draft !== undefined && { draft }),
			},
		],
		[field.name, saved, draft],
	);

	const steps = shown?.length ?? savedSteps ?? timesteps.length;
	const meta = [
		field.name,
		t`${i18n.number(steps)} steps`,
		...(field.unit === null ? [] : [field.unit]),
	].join(" · ");
	const figure = (value: number | undefined) =>
		value === undefined ? "—" : shownNumber(i18n, value);
	const loading = !read.isError && statistics === undefined;
	const name = row.body.name;

	return (
		<div
			data-slot="series-card"
			aria-busy={loading || undefined}
			className="flex flex-col"
		>
			<div className="font-medium text-sm">{name}</div>
			<div className="mt-0.5 text-foreground-secondary text-xs">{meta}</div>
			{loading ? (
				<Skeleton className="mt-3 h-16 rounded-md" />
			) : (
				shown !== undefined &&
				labels !== undefined && (
					<div className="mt-3">
						<SeriesChart
							title={t`${field.name} of ${name}`}
							unit={field.unit}
							labels={labels}
							series={chartSeries}
							width={248}
							height={64}
						/>
					</div>
				)
			)}
			{!read.isError && (
				<dl className="m-0 mt-3 flex gap-8 text-xs">
					<div>
						<dt className="text-foreground-secondary">{t`Mean`}</dt>
						<dd className="m-0 mt-px min-h-4 text-sm tabular-nums">
							{loading ? (
								<Skeleton className="mt-1 h-3.5 w-10" />
							) : (
								figure(statistics?.mean)
							)}
						</dd>
					</div>
					<div>
						<dt className="text-foreground-secondary">{t`Peak`}</dt>
						<dd className="m-0 mt-px min-h-4 text-sm tabular-nums">
							{loading ? (
								<Skeleton className="mt-1 h-3.5 w-10" />
							) : (
								figure(statistics?.max)
							)}
						</dd>
					</div>
				</dl>
			)}
			<div className="mt-3 text-foreground-faint text-xs">{t`Click to open`}</div>
		</div>
	);
}
