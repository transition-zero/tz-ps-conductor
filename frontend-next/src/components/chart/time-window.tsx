import { useLingui } from "@lingui/react/macro";
import { useId, useMemo, useState } from "react";
import { useChartStore } from "@/components/chart/store";
import {
	DAY,
	formatLabel,
	parseLabels,
	snapshotStep,
	spanWindow,
	windowBounds,
} from "@/components/chart/time";
import { Button } from "@/ui/button";
import { Field, FieldLabel } from "@/ui/field";
import { CalendarRangeIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

type Edge = "from" | "to";

/** The time window's dates as a button, opening From, To and "Whole period". Renders nothing when the labels are not dates. */
export function ChartTimeWindow({ labels }: { labels: readonly string[] }) {
	const { t, i18n } = useLingui();
	const window = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState<Partial<Record<Edge, string>>>({});
	const fromId = useId();
	const toId = useId();
	const times = useMemo(() => parseLabels(labels), [labels]);
	if (!times?.length) return null;

	const [start, end] = windowBounds(window, times.length);
	const last = end - 1;
	const hour = (snapshotStep(labels) ?? DAY) < DAY;
	const labelOf = (position: number) => labels[position] ?? "";
	const sameDay = labelOf(start).slice(0, 10) === labelOf(last).slice(0, 10);
	const sameYear = labelOf(start).slice(0, 4) === labelOf(last).slice(0, 4);
	const range = sameDay
		? formatLabel(i18n, labelOf(start))
		: t`${formatLabel(i18n, labelOf(start), { year: !sameYear })} – ${formatLabel(i18n, labelOf(last))}`;

	const toInput = (position: number) =>
		new Date(times[position] ?? 0).toISOString().slice(0, hour ? 16 : 10);
	const parse = (value: string) =>
		Date.parse(hour ? `${value}:00Z` : `${value}T00:00Z`);
	const pick = (from: number, to: number) =>
		zoom(spanWindow(from, Math.max(from, to) + 1, times.length));
	const onFrom = (value: string) => {
		const at = parse(value);
		if (Number.isNaN(at)) return;
		const from = times.findIndex((time) => time >= at);
		pick(from < 0 ? times.length - 1 : from, last);
	};
	const onTo = (value: string) => {
		const at = parse(value) + (hour ? 0 : DAY - 1);
		if (Number.isNaN(at)) return;
		const after = times.findIndex((time) => time > at);
		pick(start, after < 0 ? times.length - 1 : Math.max(0, after - 1));
	};
	// A date input fires a change per typed digit, so a value applies once it is left.
	const commit = (edge: Edge) => {
		const value = draft[edge];
		if (value === undefined) return;
		setDraft(({ [edge]: _, ...rest }) => rest);
		(edge === "from" ? onFrom : onTo)(value);
	};
	const field = (edge: Edge) => ({
		value: draft[edge] ?? toInput(edge === "from" ? start : last),
		onChange: (event: { target: { value: string } }) =>
			setDraft((current) => ({ ...current, [edge]: event.target.value })),
		onBlur: () => commit(edge),
		onKeyDown: (event: { key: string }) => {
			if (event.key === "Enter") commit(edge);
		},
	});
	const bounds = {
		type: hour ? "datetime-local" : "date",
		min: toInput(0),
		max: toInput(times.length - 1),
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button variant="ghost" size="sm" className="font-normal">
						<CalendarRangeIcon />
						<span className="sr-only">{t`Time window`}</span>
						<span className="tabular-nums">{range}</span>
						{window && (
							<span
								aria-hidden
								data-slot="chart-window-set"
								className="size-1.5 shrink-0 rounded-full bg-brand"
							/>
						)}
					</Button>
				}
			/>
			<PopoverContent
				align="end"
				aria-label={t`Time window`}
				className="w-65 gap-0 p-0"
			>
				<div className="flex flex-col gap-2 p-3">
					<Field>
						<FieldLabel htmlFor={fromId}>{t`From`}</FieldLabel>
						<Input id={fromId} {...bounds} {...field("from")} />
					</Field>
					<Field>
						<FieldLabel htmlFor={toId}>{t`To`}</FieldLabel>
						<Input id={toId} {...bounds} {...field("to")} />
					</Field>
				</div>
				<div className="flex justify-end border-t px-3 py-2">
					<Button
						variant="ghost"
						size="sm"
						disabled={!window}
						onClick={() => {
							zoom(null);
							setOpen(false);
						}}
					>
						{t`Whole period`}
					</Button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
