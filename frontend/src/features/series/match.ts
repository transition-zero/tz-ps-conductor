import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { TimestepRow } from "./csv";

export interface OffAxisRow {
	row: number;
	label: string;
}

export interface AxisMatch<V = ExtendedFloat> {
	/** One entry per axis label, in axis order; undefined where the file has none. */
	values: (V | undefined)[];
	rows: (number | undefined)[];
	offAxis: OffAxisRow[];
}

export type AxisMatchRead<V = ExtendedFloat> =
	| AxisMatch<V>
	| { problem: string };

const DATE_TIME =
	/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

type Key = { key: string } | { zoned: true };

// `2030-01-01 01:00:00` and `2030-01-01T01:00` share a key; a label that is not a
// date-time is its own key.
function keyOf(label: string): Key {
	const match = DATE_TIME.exec(label);
	if (match === null) {
		return { key: label };
	}
	const [, date, minute, second = "00", fraction = "", zone] = match;
	if (zone !== undefined) {
		return { zoned: true };
	}
	const decimals = fraction.replace(/0+$/, "");
	const seconds =
		second === "00" && decimals === ""
			? ""
			: `:${second}${decimals === "" ? "" : `.${decimals}`}`;
	return { key: `${date}T${minute}${seconds}` };
}

function axisIndex(axis: readonly string[]): Map<string, number[]> {
	const index = new Map<string, number[]>();
	for (const [position, label] of axis.entries()) {
		const found = keyOf(label);
		const key = "key" in found ? found.key : label;
		index.set(key, [...(index.get(key) ?? []), position]);
	}
	return index;
}

// An exact axis label wins over a look-alike spelling, so an axis holding both
// `T01:00` and `T01:00:00` keeps them apart; a spelling that fits several is refused.
export function matchTimesteps<V = ExtendedFloat>(
	axis: readonly string[],
	pairs: readonly (TimestepRow & { value: V })[],
): AxisMatchRead<V> {
	const exact = new Map(axis.map((label, position) => [label, position]));
	const normalised = axisIndex(axis);
	const values: (V | undefined)[] = axis.map(() => undefined);
	const rows: (number | undefined)[] = axis.map(() => undefined);
	const offAxis: OffAxisRow[] = [];
	const seenOffAxis = new Map<string, number>();
	for (const { label, value, row } of pairs) {
		const found = keyOf(label);
		if ("zoned" in found && !exact.has(label)) {
			return {
				problem: `Row ${row}'s timestep ${label} carries a time zone. The time axis has none; remove the zone or offset.`,
			};
		}
		const key = "key" in found ? found.key : label;
		let position = exact.get(label);
		if (position === undefined) {
			const candidates = normalised.get(key) ?? [];
			if (candidates.length > 1) {
				return {
					problem: `Row ${row}'s timestep ${label} matches more than one label on the time axis. Write it as the axis does.`,
				};
			}
			position = candidates[0];
		}
		const earlier =
			position === undefined ? seenOffAxis.get(key) : rows[position];
		if (earlier !== undefined) {
			return {
				problem: `Row ${row} repeats the timestep ${label} from row ${earlier}. Each timestep takes one row.`,
			};
		}
		if (position === undefined) {
			seenOffAxis.set(key, row);
			offAxis.push({ row, label });
		} else {
			values[position] = value;
			rows[position] = row;
		}
	}
	return { values, rows, offAxis };
}
