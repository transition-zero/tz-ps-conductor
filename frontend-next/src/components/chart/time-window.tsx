import { useLingui } from "@lingui/react/macro";
import { useId, useMemo, useState } from "react";
import { useChartStore } from "@/components/chart/store";
import {
	formatLabel,
	parseLabels,
	positionRange,
	windowFor,
} from "@/components/chart/time";
import { Button } from "@/ui/button";
import { Field, FieldLabel } from "@/ui/field";
import { CalendarRangeIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

const DAY = 86_400_000;

/** The time window's dates as a button, opening From, To and "Whole period". Renders nothing when the labels are not dates. */
export function ChartTimeWindow({
	snapshots,
}: {
	snapshots: readonly { index: number; label: string }[];
}) {
	const { t, i18n } = useLingui();
	const window = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const [open, setOpen] = useState(false);
	const fromId = useId();
	const toId = useId();
	const times = useMemo(
		() => parseLabels(snapshots.map(({ label }) => label)),
		[snapshots],
	);
	if (!times?.length) return null;

	const [start, end] = positionRange(snapshots, window);
	const last = end - 1;
	const hour = (times[1] ?? 0) - (times[0] ?? 0) < DAY && times.length > 1;
	const labelOf = (position: number) => snapshots[position]?.label ?? "";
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
		zoom(windowFor(snapshots, from, Math.max(from, to)));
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
			<PopoverContent align="end" className="w-65 gap-0 p-0">
				<div className="flex flex-col gap-2 p-3">
					<Field>
						<FieldLabel htmlFor={fromId}>{t`From`}</FieldLabel>
						<Input
							id={fromId}
							{...bounds}
							value={toInput(start)}
							onChange={(event) => onFrom(event.target.value)}
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor={toId}>{t`To`}</FieldLabel>
						<Input
							id={toId}
							{...bounds}
							value={toInput(last)}
							onChange={(event) => onTo(event.target.value)}
						/>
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
