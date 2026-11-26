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
import { Button } from "@/ui/button";
import { Field, FieldLabel } from "@/ui/field";
import { CalendarRangeIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

type Edge = "from" | "to";

/** Renders nothing when the labels are not dates. */
export function ChartTimeWindow({ labels }: { labels: readonly string[] }) {
	const { t, i18n } = useLingui();
	const timeWindow = useChartStore((state) => state.window);
	const zoom = useChartStore((state) => state.zoom);
	const [open, setOpen] = useState(false);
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
	const [start, end] = windowBounds(timeWindow, count);
	const last = end - 1;
	const fromMax = Math.max(0, last - MIN_ZOOM + 1);
	const toMin = Math.min(count - 1, start + MIN_ZOOM - 1);
	const hour = (snapshotStep(labels) ?? DAY) < DAY;
	const labelOf = (position: number) => labels[position] ?? "";
	const sameDay = labelOf(start).slice(0, 10) === labelOf(last).slice(0, 10);
	const sameYear = labelOf(start).slice(0, 4) === labelOf(last).slice(0, 4);
	const range = sameDay
		? hour
			? t`${formatLabel(i18n, labelOf(start), { hour })} – ${i18n.date(
					new Date(times[last] ?? 0),
					{
						hour: "2-digit",
						minute: "2-digit",
						hourCycle: "h23",
						timeZone: "UTC",
					},
				)}`
			: formatLabel(i18n, labelOf(start))
		: t`${formatLabel(i18n, labelOf(start), { year: !sameYear })} – ${formatLabel(i18n, labelOf(last))}`;

	const seconds = times.some((time) => time % 60_000 !== 0);
	const toInput = (position: number) =>
		new Date(times[position] ?? 0)
			.toISOString()
			.slice(0, !hour ? 10 : seconds ? 19 : 16);
	// A datetime-local value carries seconds only when its step asks for them.
	const parse = (value: string) =>
		Date.parse(
			!hour
				? `${value}T00:00Z`
				: value.length > 16
					? `${value}Z`
					: `${value}:00Z`,
		);
	const onFrom = (value: string) => {
		const at = parse(value);
		if (Number.isNaN(at)) return;
		const from = times.findIndex((time) => time >= at);
		const first = Math.min(from < 0 ? count - 1 : from, fromMax);
		zoom(spanWindow(first, end, count));
	};
	const onTo = (value: string) => {
		const at = parse(value) + (hour ? 0 : DAY - 1);
		if (Number.isNaN(at)) return;
		// The last match, so a wall-clock hour the clocks repeat ends on its second run.
		let last = count - 1;
		while (last >= 0 && (times[last] ?? 0) > at) last--;
		const final = Math.max(last, toMin);
		zoom(spanWindow(start, final + 1, count));
	};
	// A date input fires a change per typed digit, so a value applies once it is left.
	const commit = (edge: Edge) => {
		const { [edge]: value, ...rest } = pending.current;
		if (value === undefined) return;
		keep(rest);
		(edge === "from" ? onFrom : onTo)(value);
	};
	const field = (edge: Edge) => ({
		value: draft[edge] ?? toInput(edge === "from" ? start : last),
		onChange: (event: { target: { value: string } }) =>
			keep({ ...pending.current, [edge]: event.target.value }),
		onBlur: () => commit(edge),
		onKeyDown: (event: { key: string }) => {
			if (event.key === "Enter") commit(edge);
		},
	});
	const type = hour ? "datetime-local" : "date";

	return (
		<Popover
			open={open}
			onOpenChange={(next, { reason }) => {
				// A touch outside closes the popover before its input blurs.
				if (!next && reason !== "escape-key") {
					commit("from");
					commit("to");
				}
				setOpen(next);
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
				className="w-65 gap-0 p-0"
			>
				<div className="flex flex-col gap-2 p-3">
					<Field>
						<FieldLabel htmlFor={fromId}>{t`From`}</FieldLabel>
						<Input
							id={fromId}
							type={type}
							step={seconds ? 1 : undefined}
							min={toInput(0)}
							max={toInput(fromMax)}
							{...field("from")}
						/>
					</Field>
					<Field>
						<FieldLabel htmlFor={toId}>{t`To`}</FieldLabel>
						<Input
							id={toId}
							type={type}
							step={seconds ? 1 : undefined}
							min={toInput(toMin)}
							max={toInput(count - 1)}
							{...field("to")}
						/>
					</Field>
				</div>
				<div className="flex justify-end border-t px-3 py-2">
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
