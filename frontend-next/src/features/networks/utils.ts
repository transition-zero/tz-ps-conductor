import { plural, t } from "@lingui/core/macro";
import type { ComponentTypeSummary } from "@tz-ps-composer/sdk/generated/model";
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
