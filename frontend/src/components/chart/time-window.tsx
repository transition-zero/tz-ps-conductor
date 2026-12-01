import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useId, useMemo, useRef, useState } from "react";
import { useChartStore } from "@/components/chart/store";
import {
	DAY,
	formatLabel,
	MIN_ZOOM,
	parseLabels,
	snapshotStep,
	spanWindow,
	windowBounds,
} from "@/components/chart/time";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Calendar } from "@/ui/calendar";
import { Field, FieldLabel } from "@/ui/field";
import { CalendarRangeIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

type Edge = "from" | "to" | "fromDay" | "toDay";

const HOUR = 3_600_000;
const dayOf = (time: number) => Math.floor(time / DAY) * DAY;
const addMonths = (time: number, months: number) => {
	const from = new Date(time);
	// Not Date.UTC, which reads a year from 0 to 99 as 1900 to 1999.
	const date = new Date(0);
	date.setUTCFullYear(from.getUTCFullYear(), from.getUTCMonth() + months, 1);
	return date.getTime();
};
const monthOf = (time: number) => addMonths(time, 0);

/** Renders nothing when the labels are not dates. */
export function ChartTimeWindow({ labels }: { labels: readonly string[] }) {
	const { t, i18n } = useLingui();
	const timeWindow = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const [open, setOpen] = useState(false);
	const [months, setMonths] = useState<[number, number]>([0, 0]);
	const [picking, setPicking] = useState<number | null>(null);
	const [draft, setDraft] = useState<Partial<Record<Edge, string>>>({});
	// Read by a blur, which can fire after the popover's close has cleared the draft.
	const pending = useRef(draft);
	const keep = (next: Partial<Record<Edge, string>>) => {
		pending.current = next;
		setDraft(next);
	};
	const fromId = useId();
	const toId = useId();
	const times = useMemo(() => parseLabels(labels), [labels]);
	if (!times?.length) return null;

	const count = times.length;
	const timeAt = (position: number) => times[position] ?? 0;
	const [start, end] = windowBounds(timeWindow, count);
	const last = end - 1;
	const fromMax = Math.max(0, last - MIN_ZOOM + 1);
	const toMin = Math.min(count - 1, start + MIN_ZOOM - 1);
	const step = snapshotStep(labels) ?? DAY;
	const hour = step < DAY;
	const labelOf = (position: number) => labels[position] ?? "";
	const sameDay = labelOf(start).slice(0, 10) === labelOf(last).slice(0, 10);
	const sameYear = labelOf(start).slice(0, 4) === labelOf(last).slice(0, 4);
	const range = sameDay
		? hour
			? t`${formatLabel(i18n, labelOf(start), { hour })} – ${i18n.date(
					new Date(timeAt(last)),
					{
						hour: "2-digit",
						minute: "2-digit",
						hourCycle: "h23",
						timeZone: "UTC",
					},
				)}`
			: formatLabel(i18n, labelOf(start))
		: t`${formatLabel(i18n, labelOf(start), { year: !sameYear })} – ${formatLabel(i18n, labelOf(last))}`;

	const firstMonth = monthOf(timeAt(0));
	const lastMonth = monthOf(timeAt(count - 1));
	const openMonths = (): [number, number] => {
		const right = Math.min(
			lastMonth,
			Math.max(monthOf(timeAt(last)), addMonths(monthOf(timeAt(start)), 1)),
		);
		return [
			Math.max(
				firstMonth,
				Math.min(monthOf(timeAt(start)), addMonths(right, -1)),
			),
			right,
		];
	};
	const apart = firstMonth < lastMonth;
	const bounds = (side: 0 | 1): [number, number] => [
		side === 1 && apart ? addMonths(firstMonth, 1) : firstMonth,
		side === 0 && apart ? addMonths(lastMonth, -1) : lastMonth,
	];
	const clamp = (side: 0 | 1, month: number) => {
		const [low, high] = bounds(side);
		return Math.min(high, Math.max(low, month));
	};
	const move = (side: 0 | 1) => (date: Date) => {
		const month = clamp(side, monthOf(date.getTime()));
		setMonths(([left, right]) =>
			side === 0
				? [month, clamp(1, Math.max(right, addMonths(month, 1)))]
				: [clamp(0, Math.min(left, addMonths(month, -1))), month],
		);
	};

	const fromIndex = (at: number) => {
		const from = times.findIndex((time) => time >= at);
		return from < 0 ? count - 1 : from;
	};
	// The last match, so a wall-clock hour the clocks repeat ends on its second run.
	const toIndex = (at: number) => {
		let index = count - 1;
		while (index >= 0 && timeAt(index) > at) index--;
		return index;
	};
	const pick = (date: Date) => {
		const day = date.getTime();
		if (picking === null) {
			keep({});
			setPicking(day);
			return;
		}
		setPicking(null);
		const [from, to] = picking <= day ? [picking, day] : [day, picking];
		const final = Math.min(
			count - 1,
			Math.max(toIndex(to + DAY - 1), fromIndex(from) + MIN_ZOOM - 1),
		);
		const first = Math.max(0, Math.min(fromIndex(from), final - MIN_ZOOM + 1));
		zoom(spanWindow(first, final + 1, count));
	};

	const seconds = times.some((time) => time % 60_000 !== 0);
	const isoOf = (position: number) => new Date(timeAt(position)).toISOString();
	const toInput = (position: number) =>
		isoOf(position).slice(11, seconds ? 19 : 16);
	const dayInput = (time: number) => new Date(time).toISOString().slice(0, 10);
	// A time value carries seconds only when its step asks for them.
	const parse = (position: number, value: string) =>
		Date.parse(
			`${isoOf(position).slice(0, 10)}T${value}${value.length > 5 ? "" : ":00"}Z`,
		);
	const firstDay = dayOf(timeAt(0));
	const lastDay = dayOf(timeAt(count - 1));
	const onFrom = (at: number) =>
		zoom(spanWindow(Math.min(fromIndex(at), fromMax), end, count));
	const onTo = (at: number) =>
		zoom(spanWindow(start, Math.max(toIndex(at), toMin) + 1, count));
	const apply = (edge: Edge, value: string) => {
		if (edge === "from" || edge === "to") {
			const at = parse(edge === "from" ? start : last, value);
			if (!Number.isNaN(at)) (edge === "from" ? onFrom : onTo)(at);
			return;
		}
		// An unfinished date reads as "", and a date input lets a typed day past min or max through.
		const day = Date.parse(`${value}T00:00Z`);
		if (Number.isNaN(day) || day < firstDay || day > lastDay) return;
		if (edge === "fromDay" ? day > toDay : day < fromDay) return;
		if (edge === "fromDay") onFrom(day);
		else onTo(day + DAY - 1);
		move(edge === "fromDay" ? 0 : 1)(new Date(day));
	};
	// A date or time input fires a change per typed digit, so a value applies once it is left.
	const commit = (edge: Edge) => {
		const { [edge]: value, ...rest } = pending.current;
		if (value === undefined) return;
		keep(rest);
		apply(edge, value);
	};
	const fromDay = picking ?? dayOf(timeAt(start));
	const toDay = dayOf(timeAt(last));
	const shown = (edge: Edge) => {
		if (edge === "fromDay") return dayInput(fromDay);
		if (edge === "toDay") return picking === null ? dayInput(toDay) : "";
		return toInput(
			edge === "to" ? last : picking === null ? start : fromIndex(picking),
		);
	};
	const field = (edge: Edge) => ({
		value: draft[edge] ?? shown(edge),
		disabled: picking !== null,
		onChange: (event: { target: { value: string } }) =>
			keep({ ...pending.current, [edge]: event.target.value }),
		onBlur: () => commit(edge),
		onKeyDown: (event: { key: string }) => {
			if (event.key === "Enter") commit(edge);
		},
	});

	const days = Math.round((toDay - fromDay) / DAY) + 1;
	const hours = Math.round((timeAt(last) - timeAt(start) + step) / HOUR);
	const daysText = plural(days, { one: "# day", other: "# days" });
	const size =
		hour && step % HOUR === 0
			? t`${daysText} · ${plural(hours, { one: "# hour", other: "# hours" })}`
			: daysText;
	const oneYear =
		new Date(firstMonth).getUTCFullYear() ===
		new Date(lastMonth).getUTCFullYear();
	const calendar = (side: 0 | 1) => (
		<Calendar
			className="flex-1"
			mode="range"
			timeZone="UTC"
			captionLayout={oneYear ? "dropdown-months" : "dropdown"}
			startMonth={new Date(bounds(side)[0])}
			endMonth={new Date(bounds(side)[1])}
			disabled={[{ before: new Date(firstDay) }, { after: new Date(lastDay) }]}
			month={new Date(months[side])}
			onMonthChange={move(side)}
			selected={{
				from: new Date(fromDay),
				to: picking === null ? new Date(toDay) : undefined,
			}}
			onSelect={(_, day) => pick(day)}
			labels={{
				labelNav: () => (side === 0 ? t`From calendar` : t`To calendar`),
				labelMonthDropdown: () => (side === 0 ? t`From month` : t`To month`),
				labelYearDropdown: () => (side === 0 ? t`From year` : t`To year`),
			}}
		/>
	);
	const edge = (
		id: string,
		label: string,
		timeLabel: string,
		day: Edge,
		time: Edge,
	) => (
		<Field>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<div className="flex gap-2">
				<Input
					id={id}
					type="date"
					min={dayInput(firstDay)}
					max={dayInput(lastDay)}
					className={cn(
						"flex-1 [&::-webkit-calendar-picker-indicator]:hidden",
						day === "toDay" &&
							picking !== null &&
							"border-ring ring-2 ring-ring/25",
					)}
					{...field(day)}
				/>
				{hour && (
					<Input
						type="time"
						aria-label={timeLabel}
						step={seconds ? 1 : undefined}
						className="w-24 [&::-webkit-calendar-picker-indicator]:hidden"
						{...field(time)}
					/>
				)}
			</div>
		</Field>
	);

	return (
		<Popover
			open={open}
			onOpenChange={(next, { reason }) => {
				// A touch outside closes the popover before its input blurs.
				if (!next && reason !== "escape-key") {
					commit("fromDay");
					commit("toDay");
					commit("from");
					commit("to");
				}
				if (next) setMonths(openMonths());
				setOpen(next);
				setPicking(null);
				keep({});
			}}
		>
			<PopoverTrigger
				render={
					<Button variant="ghost" size="sm" className="font-normal">
						<CalendarRangeIcon />
						<span className="sr-only">{t`Time window`}</span>
						<span className="tabular-nums">{range}</span>
						{timeWindow && (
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
				className="w-auto gap-0 p-0"
			>
				<div className="flex">
					{calendar(0)}
					{calendar(1)}
				</div>
				<div className="grid grid-cols-2 gap-6 border-t p-3">
					{edge(fromId, t`From`, t`From time`, "fromDay", "from")}
					{edge(toId, t`To`, t`To time`, "toDay", "to")}
				</div>
				<div className="flex items-center justify-between gap-3 border-t px-3 py-2">
					<span aria-live="polite" className="text-muted-foreground">
						{picking === null ? size : t`Now pick the end day.`}
					</span>
					<Button
						variant="ghost"
						size="sm"
						disabled={!timeWindow}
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
