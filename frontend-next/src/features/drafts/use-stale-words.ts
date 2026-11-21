import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type DraftRecord, seriesPart } from "@/features/drafts/record";
import { changedSeries } from "@/features/drafts/series-draft";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { changeCount } from "@/features/drafts/utils";

// `moved` is whether no part of the draft rests on `target`; `behind` says which parts
// rest on an older version, and on which, and is empty when none does.
export function useStaleWords(
	project: string,
	name: string,
	record: DraftRecord | undefined,
	target: string | undefined,
): { moved: boolean; behind: string } {
	const { t, i18n } = useLingui();
	const components =
		record !== undefined && record.entries.length > 0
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
	if (
		moved &&
		(components === undefined || series === undefined || components === series)
	) {
		const was = named(
			components === undefined ? seriesNumber : componentNumber,
		);
		return {
			moved,
			behind: plural(changeCount(record), {
				one: `Your # change sits on ${was}.`,
				other: `Your # changes sit on ${was}.`,
			}),
		};
	}
	const componentsWere = named(componentNumber);
	const seriesWere = named(seriesNumber);
	return {
		moved,
		behind: [
			componentsBehind ? t`Your component edits sit on ${componentsWere}.` : "",
			seriesBehind ? t`Your series edits sit on ${seriesWere}.` : "",
		]
			.filter((sentence) => sentence !== "")
			.join(" "),
	};
}
