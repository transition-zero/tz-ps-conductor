import { t } from "@lingui/core/macro";
import type { NetworkSeriesWrite } from "@tz-ps-conductor/sdk/generated/model";
import {
	addressed,
	byComponent,
	type SeriesAddress,
	type SeriesDraft,
	seriesAt,
} from "@/features/drafts/series-draft";
import type { SaveSent } from "@/features/drafts/use-save-version";
import { i18n } from "@/i18n";
import { type Fit, fileSpan, fitSummary } from "./fit";
import { andList } from "./list";

export const IMPORT_CAP = 20_000_000;

export const NOT_IMPORTED = "";

// Case, surrounding spaces, and runs of spaces or underscores do not tell names apart.
const key = (name: string) =>
	name
		.trim()
		.toLowerCase()
		.replace(/[\s_]+/g, " ");

/**
 * Each header's component. Exact names are claimed first; a header that matches none
 * then takes the one component equal to it ignoring case, surrounding spaces and runs of
 * spaces or underscores, of those no exact name took.
 */
export function matchByName(
	headers: readonly (string | undefined)[],
	components: readonly string[],
): (string | undefined)[] {
	const exact = new Set(components);
	const taken = new Set(
		headers.filter((header) => header !== undefined && exact.has(header)),
	);
	const byKey = new Map<string, string[]>();
	for (const name of components) {
		if (taken.has(name)) continue;
		byKey.set(key(name), [...(byKey.get(key(name)) ?? []), name]);
	}
	return headers.map((header) => {
		if (header === undefined) return undefined;
		if (exact.has(header)) return header;
		const found = byKey.get(key(header));
		return found?.length === 1 ? found[0] : undefined;
	});
}

const UNIT_SUFFIX = /^(.*?)\s*\[([^\]]*)\]$/;

/**
 * A heading's name and unit suffix. The CSV reader has already taken off its formula
 * guard, so it is not taken off again: `'=G2` names `'=G2`, not `=G2`.
 */
export function splitHeading(text: string): {
	name: string;
	unit: string | undefined;
} {
	const [, name, unit] = UNIT_SUFFIX.exec(text.trim()) ?? [];
	return name === undefined || unit === undefined
		? { name: text.trim(), unit: undefined }
		: { name, unit: unit.trim() };
}

/** The first `shown` names, and how many more. */
export function listed(names: readonly string[], shown = 3): string {
	const named = names.slice(0, shown);
	const more = names.length - named.length;
	if (more === 0) return andList(named);
	const first = named.join(", ");
	const count = i18n.number(more);
	return t(i18n)`${first} and ${count} more`;
}

/** Whether the draft holds cells, a whole series or a removal at `at`. */
export function holdsEdits(part: SeriesDraft | undefined, at: SeriesAddress) {
	return (
		Object.keys(seriesAt(part?.changes, at) ?? {}).length > 0 ||
		seriesAt(part?.values, at) !== undefined ||
		seriesAt(part?.removed, at) !== undefined
	);
}

/** The cells the draft holds at `at`, a whole series counting each of its values. */
export function editedCells(part: SeriesDraft | undefined, at: SeriesAddress) {
	return (
		seriesAt(part?.values, at)?.length ??
		Object.keys(seriesAt(part?.changes, at) ?? {}).length
	);
}

/** The draft's cells, whole series and removal at `at`, as one comparable text. */
export function editsOf(part: SeriesDraft | undefined, at: SeriesAddress) {
	const cells = seriesAt(part?.changes, at) ?? {};
	const values = seriesAt(part?.values, at);
	return JSON.stringify([
		Object.entries(cells).sort(([a], [b]) => Number(a) - Number(b)),
		// NaN, the infinities and -0 written so JSON tells them apart.
		values === undefined
			? null
			: Array.from(values, (value) =>
					Number.isFinite(value) && !Object.is(value, -0)
						? value
						: String(Object.is(value, -0) ? "-0" : value),
				),
		seriesAt(part?.removed, at) !== undefined,
	]);
}

/** The draft without its cells, whole series and removals at each of `ats`. */
export function withoutSeries(
	part: SeriesDraft,
	ats: readonly SeriesAddress[],
): SeriesDraft {
	const at = (address: SeriesAddress) =>
		ats.some(
			(each) =>
				each.type === address.type &&
				each.attribute === address.attribute &&
				each.component === address.component,
		);
	const keep = <T>(
		byType: Readonly<Record<string, Record<string, Record<string, T>>>>,
	) => byComponent([...addressed(byType)].filter(([address]) => !at(address)));
	const { removed, values, ...rest } = part;
	const kept = removed && keep(removed);
	const left = values && keep(values);
	return {
		...rest,
		changes: keep(part.changes),
		...(left !== undefined && Object.keys(left).length > 0 && { values: left }),
		...(kept !== undefined &&
			Object.keys(kept).length > 0 && { removed: kept }),
	};
}

/** The version's description: the file, its span, and how it was fitted. */
export function versionText(file: File, fit: Fit): string {
	const span = fileSpan(fit);
	const between = !fit.offers.between
		? []
		: fit.choices.between === "line"
			? [t(i18n)`A straight line between the file's values.`]
			: [t(i18n)`The last value held between the file's values.`];
	return [
		t(i18n)`Imported from ${file.name}: ${span}.`,
		...between,
		...fitSummary(fit),
	].join(" ");
}

// What the server found changed, as the columns mapped: new where the component held
// no series.
export function importedToast(
	attribute: string,
	{ created, changed, unchanged }: NetworkSeriesWrite,
	held: Readonly<Record<string, number>>,
) {
	const replaced = changed.filter(({ component }) =>
		Object.hasOwn(held, component),
	).length;
	const added = changed.length - replaced;
	const parts = [
		added > 0 ? t`${i18n.number(added)} new` : undefined,
		replaced > 0 ? t`${i18n.number(replaced)} replaced` : undefined,
		unchanged.length > 0
			? t`${i18n.number(unchanged.length)} unchanged`
			: undefined,
	].filter((part) => part !== undefined);
	const list = parts.join(", ");
	return created
		? { title: t`Imported ${attribute}: ${list}.`, type: "success" as const }
		: { title: t`Nothing changed: ${list}.` };
}

/** Whether `record` renames or deletes any of the saved components `names` of `type`. */
export function movesAny(
	sent: SaveSent | undefined,
	type: string,
	names: readonly string[],
): boolean {
	const named = new Set(names);
	return (sent?.moved ?? []).some(
		(each) => each.type === type && named.has(each.name),
	);
}
