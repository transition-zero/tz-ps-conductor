import { useLingui } from "@lingui/react/macro";
import type * as React from "react";
import { useEffect, useRef } from "react";
import { type Chevron, type DayButton, DayPicker } from "react-day-picker";
import { enGB } from "react-day-picker/locale";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from "@/ui/icons";

function Calendar({
	className,
	classNames,
	showOutsideDays = true,
	captionLayout = "label",
	formatters,
	components,
	labels,
	...props
}: React.ComponentProps<typeof DayPicker>) {
	const { t, i18n } = useLingui();
	const date = (value: Date, options: Intl.DateTimeFormatOptions) =>
		i18n.date(value, { ...options, timeZone: props.timeZone });
	const fullDate = (value: Date) =>
		date(value, {
			weekday: "long",
			day: "numeric",
			month: "long",
			year: "numeric",
		});
	const nav = cn(
		buttonVariants({ variant: "ghost" }),
		"size-(--cell-size) p-0 text-muted-foreground select-none aria-disabled:opacity-40",
	);

	return (
		<DayPicker
			showOutsideDays={showOutsideDays}
			fixedWeeks
			locale={enGB}
			className={cn(
				"group/calendar p-3 [--cell-radius:var(--radius-md)] [--cell-size:--spacing(8)]",
				String.raw`rtl:**:[.rdp-button\_next>svg]:rotate-180`,
				String.raw`rtl:**:[.rdp-button\_previous>svg]:rotate-180`,
				className,
			)}
			captionLayout={captionLayout}
			labels={{
				labelNext: () => t`Next month`,
				labelPrevious: () => t`Previous month`,
				labelMonthDropdown: () => t`Month`,
				labelYearDropdown: () => t`Year`,
				labelNav: () => t`Months`,
				labelGrid: (value) => date(value, { month: "long", year: "numeric" }),
				labelWeekday: (value) => date(value, { weekday: "long" }),
				labelDayButton: (value, modifiers) => {
					const day = modifiers.today
						? t`Today, ${fullDate(value)}`
						: fullDate(value);
					return modifiers.selected ? t`${day}, selected` : day;
				},
				...labels,
			}}
			formatters={{
				formatCaption: (value) =>
					date(value, { month: "long", year: "numeric" }),
				formatDay: (value) => date(value, { day: "numeric" }),
				formatMonthDropdown: (value) => date(value, { month: "short" }),
				formatYearDropdown: (value) => date(value, { year: "numeric" }),
				// Two letters, as Mo Tu We.
				formatWeekdayName: (value) =>
					date(value, { weekday: "short" }).slice(0, 2),
				...formatters,
			}}
			classNames={{
				root: "w-fit",
				months: "relative flex flex-col gap-4",
				month: "flex w-full flex-col gap-3",
				nav: "absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1",
				button_previous: nav,
				button_next: nav,
				month_caption:
					"flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)",
				dropdowns:
					"flex h-(--cell-size) w-full items-center justify-center gap-2 text-[0.9375rem] font-medium",
				dropdown_root:
					"relative rounded-md border border-input bg-card has-focus-visible:border-ring has-focus-visible:ring-2 has-focus-visible:ring-ring/25",
				dropdown: "absolute inset-0 cursor-pointer opacity-0",
				caption_label: cn(
					"font-medium select-none",
					captionLayout === "label"
						? "text-[0.9375rem]"
						: "flex h-7 items-center gap-1 ps-2.5 pe-1.5 text-[0.9375rem] [&>svg]:size-3.5 [&>svg]:text-muted-foreground",
				),
				month_grid: "w-full border-collapse",
				weekdays: "flex",
				weekday:
					"flex-1 text-[0.8125rem] font-normal text-muted-foreground select-none",
				week: "mt-1 flex w-full",
				day: "group/day relative aspect-square h-full w-full p-0 text-center select-none",
				range_start: "rounded-s-(--cell-radius) bg-brand-soft",
				range_middle: "bg-brand-soft",
				range_end: "rounded-e-(--cell-radius) bg-brand-soft",
				today: "",
				outside: "bg-transparent!",
				disabled: "text-muted-foreground opacity-40",
				hidden: "",
				...classNames,
			}}
			components={{
				Chevron: CalendarChevron,
				DayButton: CalendarDayButton,
				...components,
			}}
			{...props}
		/>
	);
}

function CalendarChevron({
	className,
	orientation,
	...props
}: React.ComponentProps<typeof Chevron>) {
	const Icon =
		orientation === "left"
			? ChevronLeftIcon
			: orientation === "right"
				? ChevronRightIcon
				: ChevronDownIcon;
	return (
		<Icon
			className={cn(
				"size-4",
				orientation !== "down" && "rtl:rotate-180",
				className,
			)}
			{...props}
		/>
	);
}

function CalendarDayButton({
	className,
	day,
	modifiers,
	...props
}: React.ComponentProps<typeof DayButton>) {
	const ref = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (modifiers.focused) ref.current?.focus();
	}, [modifiers.focused]);

	return (
		<Button
			ref={ref}
			variant="ghost"
			size="icon"
			data-selected={modifiers.selected}
			data-range-middle={modifiers.range_middle}
			data-outside={modifiers.outside}
			className={cn(
				"size-auto aspect-square data-[outside=true]:text-foreground-faint w-full min-w-(--cell-size) rounded-(--cell-radius) text-[0.9375rem] font-normal tabular-nums data-[range-middle=true]:rounded-none data-[range-middle=true]:hover:bg-transparent data-[selected=true]:not-data-[range-middle=true]:bg-brand data-[selected=true]:not-data-[range-middle=true]:font-semibold data-[selected=true]:not-data-[range-middle=true]:text-brand-foreground",
				className,
			)}
			{...props}
		/>
	);
}

export { Calendar };
