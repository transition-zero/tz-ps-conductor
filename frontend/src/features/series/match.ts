import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";
import type { TimestepValue } from "./csv";

export interface OffAxisRow {
	row: number;
	label: string;
}

export interface AxisMatch {
	/** One entry per axis label, in axis order; undefined where the file has none. */
	values: (ExtendedFloat | undefined)[];
	rows: (number | undefined)[];
	offAxis: OffAxisRow[];
}

export type AxisMatchRead = AxisMatch | { problem: string };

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

function axisIndex(axis: readonly string[]): Map<string, number> {
	const index = new Map<string, number>();
	for (const [position, label] of axis.entries()) {
		const found = keyOf(label);
		const key = "key" in found ? found.key : label;
		if (!index.has(key)) {
			index.set(key, position);
		}
	}
	return index;
}

export function matchTimesteps(
	axis: readonly string[],
	pairs: readonly TimestepValue[],
): AxisMatchRead {
	const exact = new Map(axis.map((label, position) => [label, position]));
	const normalised = axisIndex(axis);
	const values: (ExtendedFloat | undefined)[] = axis.map(() => undefined);
	const rows: (number | undefined)[] = axis.map(() => undefined);
	const offAxis: OffAxisRow[] = [];
	const seen = new Map<string, number>();
	for (const { label, value, row } of pairs) {
		const found = keyOf(label);
		if ("zoned" in found && !exact.has(label)) {
			return {
				problem: `Row ${row}'s timestep ${label} carries a time zone. The time axis has none; remove the zone or offset.`,
			};
		}
		const key = "key" in found ? found.key : label;
		const earlier = seen.get(key);
		if (earlier !== undefined) {
			return {
				problem: `Row ${row} repeats the timestep ${label} from row ${earlier}. Each timestep takes one row.`,
			};
		}
		seen.set(key, row);
		const position = exact.get(label) ?? normalised.get(key);
		if (position === undefined) {
			offAxis.push({ row, label });
		} else {
			values[position] = value;
			rows[position] = row;
		}
	}
	return { values, rows, offAxis };
}
