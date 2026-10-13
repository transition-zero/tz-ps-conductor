import type { ExtendedFloat } from "#/sdk/generated/model/extendedFloat";

export type FillMethod = "refuse" | "forward" | "back" | "linear" | "constant";

export type Fill =
	| { method: Exclude<FillMethod, "constant"> }
	| { method: "constant"; value: ExtendedFloat | undefined };

export interface Filled {
	values: ExtendedFloat[];
	filled: boolean[];
	count: number;
}

export type FillRead = Filled | { problem: string };

const OTHERS: Record<"forward" | "back" | "linear", string> = {
	forward: "Back fill or a constant can.",
	back: "Forward fill or a constant can.",
	linear: "A constant can.",
};

const NAMES: Record<"forward" | "back" | "linear", string> = {
	forward: "forward fill",
	back: "back fill",
	linear: "linear interpolation",
};

function timesteps(count: number): string {
	return count === 1 ? "timestep" : `${count} timesteps`;
}

function interpolate(
	before: ExtendedFloat,
	after: ExtendedFloat,
	step: number,
	steps: number,
): number | undefined {
	return typeof before === "number" && typeof after === "number"
		? (before * (steps - step) + after * step) / steps
		: undefined;
}

/**
 * Fills only what the method defines: a gap with no value on the side the method
 * reads from, or beside a NaN or infinity under linear interpolation, refuses the
 * whole fill rather than borrowing another method's answer.
 */
export function fillGaps(
	values: readonly (ExtendedFloat | undefined)[],
	labels: readonly string[],
	fill: Fill,
): FillRead {
	const known = values.flatMap((value, index) =>
		value === undefined ? [] : [index],
	);
	const gaps = values.length - known.length;
	const filled = values.map((value) => value === undefined);
	if (gaps === 0) {
		return {
			values: values.flatMap((value) => (value === undefined ? [] : [value])),
			filled,
			count: 0,
		};
	}
	if (fill.method === "refuse") {
		return {
			problem:
				"Choose a fill, or upload a file with a value for every timestep.",
		};
	}
	if (fill.method === "constant") {
		const { value } = fill;
		return value === undefined
			? {
					problem:
						"Enter a number for the constant: a value such as 0, NaN or Infinity.",
				}
			: { values: values.map((held) => held ?? value), filled, count: gaps };
	}
	const first = known[0] ?? values.length;
	const last = known[known.length - 1] ?? -1;
	if (first > 0 && fill.method !== "back") {
		return {
			problem: `No value comes before ${labels[0]}, so ${NAMES[fill.method]} cannot fill the first ${timesteps(first)}. ${OTHERS[fill.method]}`,
		};
	}
	if (last < values.length - 1 && fill.method !== "forward") {
		return {
			problem: `No value comes after ${labels[values.length - 1]}, so ${NAMES[fill.method]} cannot fill the last ${timesteps(values.length - 1 - last)}. ${OTHERS[fill.method]}`,
		};
	}
	const nextKnown: number[] = [];
	for (let index = values.length - 1, next = -1; index >= 0; index -= 1) {
		nextKnown[index] = next;
		if (values[index] !== undefined) {
			next = index;
		}
	}
	const result: ExtendedFloat[] = [];
	let previous = -1;
	for (const [index, held] of values.entries()) {
		if (held !== undefined) {
			result.push(held);
			previous = index;
			continue;
		}
		const next = nextKnown[index] ?? -1;
		const before = values[previous];
		const after = values[next];
		if (fill.method === "forward" && before !== undefined) {
			result.push(before);
		} else if (fill.method === "back" && after !== undefined) {
			result.push(after);
		} else if (before !== undefined && after !== undefined) {
			const value = interpolate(
				before,
				after,
				index - previous,
				next - previous,
			);
			if (value === undefined) {
				const odd = typeof before === "number" ? next : previous;
				return {
					problem: `Linear interpolation needs a number either side of ${labels[index]}; ${labels[odd]} holds ${values[odd]}. Forward fill, back fill or a constant can fill it.`,
				};
			}
			result.push(value);
		}
	}
	return { values: result, filled, count: gaps };
}
