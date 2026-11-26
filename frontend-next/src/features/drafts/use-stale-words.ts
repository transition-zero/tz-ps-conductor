import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { changeCount } from "@/features/drafts/utils";

// `moved` is whether no part of the draft rests on `target`, and `oneBase` whether
// every part then rests on the same older version, the case the design draws. `behind`
// says which parts rest on an older version, and on which, and is empty when none
// does; `drafted` says the same in the Re-apply dialog's words. `on` is the number of
// the oldest version a part rests on, once read.
export function useStaleWords(
	project: string,
	name: string,
	record: DraftRecord | undefined,
	target: string | undefined,
): {
	moved: boolean;
	oneBase: boolean;
	behind: string;
	drafted: string;
	on: number | undefined;
} {
	const { t, i18n } = useLingui();
	const components =
		record !== undefined &&
		(record.entries.length > 0 || record.constraints !== undefined)
			? record.baseVersion
			: undefined;
	const series =
		record !== undefined && changedSeries(seriesPart(record)).length > 0
			? (record.seriesBaseVersion ?? record.baseVersion)
			: undefined;
	const componentNumber = useVersionNumber(project, name, components);
	const seriesNumber = useVersionNumber(project, name, series);
	const named = (number: number | undefined) =>
		number === undefined ? t`an earlier version` : t`v${i18n.number(number)}`;
	const componentsBehind = components !== undefined && components !== target;
	const seriesBehind = series !== undefined && series !== target;
	const moved =
		(components === undefined || componentsBehind) &&
		(series === undefined || seriesBehind);
	const numbers = [
		componentsBehind ? componentNumber : undefined,
		seriesBehind ? seriesNumber : undefined,
	].filter((number) => number !== undefined);
	const on = numbers.length === 0 ? undefined : Math.min(...numbers);
	if (
		moved &&
		(components === undefined || series === undefined || components === series)
	) {
		const was = named(
			components === undefined ? seriesNumber : componentNumber,
		);
		const count = changeCount(record);
		return {
			moved,
			oneBase: true,
			behind: plural(count, {
				one: `Your # change sits on ${was}.`,
				other: `Your # changes sit on ${was}.`,
			}),
			drafted: plural(count, {
				one: `Your # change was drafted on ${was}.`,
				other: `Your # changes were drafted on ${was}.`,
			}),
			on,
		};
	}
	const componentsWere = named(componentNumber);
	// Constraint changes rest on the components' base, so they share its sentence.
	const withComponents = (record?.entries.length ?? 0) > 0;
	const withConstraints = record?.constraints !== undefined;
	const edited = (was: string) =>
		withComponents && withConstraints
			? t`Your component and constraint edits sit on ${was}.`
			: withConstraints
				? t`Your constraint edits sit on ${was}.`
				: t`Your component edits sit on ${was}.`;
	const seriesWere = named(seriesNumber);
	const behind = [
		componentsBehind ? edited(componentsWere) : "",
		seriesBehind ? t`Your series edits sit on ${seriesWere}.` : "",
	]
		.filter((sentence) => sentence !== "")
		.join(" ");
	return { moved, oneBase: false, behind, drafted: behind, on };
}
