import { plural, t } from "@lingui/core/macro";
import type {
	ComponentBody,
	ComponentTypeDescription,
	ComponentTypeSummary,
} from "@tz-ps-composer/sdk/generated/model";
import { i18n } from "@/i18n";

const PYPSA_ROWS: readonly { token: string; always: boolean }[] = [
	{ token: "buses", always: true },
	{ token: "lines", always: true },
	{ token: "links", always: false },
	{ token: "transformers", always: false },
	{ token: "generators", always: true },
	{ token: "loads", always: true },
	{ token: "storage_units", always: true },
	{ token: "stores", always: false },
];

export function componentRows(
	framework: string,
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
): { token: string; count: number }[] {
	const tokens = declared.map((type) => type.url_token);
	const rows =
		framework.toLowerCase() === "pypsa"
			? PYPSA_ROWS.filter(
					({ token, always }) =>
						tokens.includes(token) && (always || (counts[token] ?? 0) > 0),
				).map(({ token }) => token)
			: tokens;
	return rows.map((token) => ({ token, count: counts[token] ?? 0 }));
}

// A url token is already the plural: `tech_nodes` -> `Tech nodes`.
function tokenLabel(token: string): string {
	const words = token.replaceAll("_", " ");
	return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

export function typeLabel(token: string): string {
	const known: Record<string, string> = {
		buses: t`Buses`,
		lines: t`Lines`,
		links: t`Links`,
		transformers: t`Transformers`,
		generators: t`Generators`,
		loads: t`Loads`,
		storage_units: t`Storage units`,
		stores: t`Stores`,
		nodes: t`Nodes`,
		techs: t`Techs`,
		tech_nodes: t`Tech nodes`,
	};
	return known[token] ?? tokenLabel(token);
}

export function weightingLabel(name: string): string {
	const known: Record<string, string> = {
		objective: t({ message: "Objective", context: "snapshot weighting" }),
		generators: t({ message: "Generators", context: "snapshot weighting" }),
		stores: t({ message: "Stores", context: "snapshot weighting" }),
	};
	return known[name] ?? tokenLabel(name);
}

function shownNumber(value: number): string {
	const shown = i18n.number(value, { maximumFractionDigits: 6 });
	return shown === "-0" ? "0" : shown;
}

// Compared as they read, so values that differ past the shown digits are one value.
export function describeWeighting(values: readonly number[]): string {
	const distinct = new Set(values.map(shownNumber));
	const [only] = distinct;
	if (distinct.size === 1 && only !== undefined)
		return t`${only} at every snapshot`;
	let least = Number.POSITIVE_INFINITY;
	let most = Number.NEGATIVE_INFINITY;
	for (const value of values) {
		least = Math.min(least, value);
		most = Math.max(most, value);
	}
	const from = shownNumber(least);
	const to = shownNumber(most);
	return t`${from} to ${to}, ${plural(distinct.size, { one: "# value", other: "# values" })}`;
}

export function isSameWeighting(
	left: readonly number[],
	right: readonly number[],
): boolean {
	return (
		left.length === right.length &&
		left.every(
			(value, at) =>
				shownNumber(value) === shownNumber(right[at] ?? Number.NaN),
		)
	);
}

export type FieldDefaults = Readonly<Record<string, unknown>>;

export function typeDefaults(
	description: ComponentTypeDescription | undefined,
): FieldDefaults {
	return Object.fromEntries(
		(description?.fields ?? []).map((field) => [field.name, field.default]),
	);
}

export function fieldValue(
	component: ComponentBody,
	defaults: FieldDefaults,
	name: string,
): unknown {
	const own = component[name];
	return own === "" || own == null ? defaults[name] : own;
}

// The design's display colour (D216): 85% saturation, and a light colour 4% darker.
export function calmColour(colour: string): string {
	const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim());
	if (match?.[1] === undefined) return colour;
	const hex = match[1].length === 3 ? match[1].replace(/./g, "$&$&") : match[1];
	const [r, g, b] = [0, 2, 4].map(
		(at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255,
	) as [number, number, number];
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const range = max - min;
	let light = (max + min) / 2;
	let saturation =
		range === 0
			? 0
			: light > 0.5
				? range / (2 - max - min)
				: range / (max + min);
	let hue = 0;
	if (range !== 0)
		hue =
			max === r
				? (g - b) / range + (g < b ? 6 : 0)
				: max === g
					? (b - r) / range + 2
					: (r - g) / range + 4;
	hue /= 6;
	saturation *= 0.85;
	if (light > 0.55) light -= 0.04;
	const q =
		light < 0.5
			? light * (1 + saturation)
			: light + saturation - light * saturation;
	const p = 2 * light - q;
	const channel = (t: number) => {
		const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
		if (u < 1 / 6) return p + (q - p) * 6 * u;
		if (u < 1 / 2) return q;
		if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
		return p;
	};
	return `#${[hue + 1 / 3, hue, hue - 1 / 3]
		.map((t) =>
			Math.round(channel(t) * 255)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}
