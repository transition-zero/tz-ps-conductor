import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { NumberBounds } from "@/components/number-range";
import { shownNumber } from "@/lib/format-number";

// In the order the popover draws them.
export const QUICK_FILTERS = [
	"zero",
	"not_zero",
	"empty",
	"unbounded",
] as const;

export type QuickFilter = (typeof QUICK_FILTERS)[number];

/** The numbers a column's filter keeps: a range, or what one quick chip names. */
export interface NumberFilter extends NumberBounds {
	is?: QuickFilter;
}

const isBound = (value: unknown) =>
	value === undefined || (typeof value === "number" && Number.isFinite(value));

export function isNumberFilter({
	min,
	max,
	is,
}: Record<string, unknown>): boolean {
	if (is !== undefined)
		return (
			min === undefined &&
			max === undefined &&
			QUICK_FILTERS.some((each) => each === is)
		);
	return (
		isBound(min) &&
		isBound(max) &&
		!(typeof min === "number" && typeof max === "number" && min > max)
	);
}

export const filtersNumbers = ({ min, max, is }: NumberFilter) =>
	min !== undefined || max !== undefined || is !== undefined;

/** Whether a cell passes; a range keeps no unbounded number, which no bar of it draws. */
export function numberPasses(
	{ min, max, is }: NumberFilter,
	number: number | undefined,
	empty: boolean,
): boolean {
	switch (is) {
		case "zero":
			return number === 0;
		case "not_zero":
			return number !== undefined && number !== 0;
		case "empty":
			return empty;
		case "unbounded":
			return number !== undefined && !Number.isFinite(number);
		case undefined:
			return (
				(min === undefined && max === undefined) ||
				(number !== undefined &&
					Number.isFinite(number) &&
					number >= (min ?? number) &&
					number <= (max ?? number))
			);
	}
}

export const quickLabel = (quick: QuickFilter) =>
	({
		zero: t`Zero`,
		not_zero: t`Not zero`,
		empty: t`Empty`,
		unbounded: t`Unbounded`,
	})[quick];

/** What a chip says of it, such as "50–600 MW". */
export function numberSummary(
	{ min, max, is }: NumberFilter,
	unit: string | null,
): string {
	if (is !== undefined) return quickLabel(is);
	const from = min === undefined ? undefined : shownNumber(i18n, min);
	const to = max === undefined ? undefined : shownNumber(i18n, max);
	const range =
		from === undefined
			? `≤ ${to}`
			: to === undefined
				? `≥ ${from}`
				: min === max
					? from
					: // A dash beside a minus sign is hard to read.
						(min ?? 0) < 0
						? t`${from} to ${to}`
						: `${from}–${to}`;
	return unit === null ? range : `${range} ${unit}`;
}
