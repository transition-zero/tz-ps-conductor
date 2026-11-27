import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import {
	componentPart,
	constraintPart,
	type DraftRecord,
	recordOf,
	seriesPart,
} from "@/features/drafts/record";
import {
	addressed,
	axisCompatible,
	axisFingerprint,
	byComponent,
	type SeriesAddress,
	seriesAt,
} from "@/features/drafts/series-draft";
import {
	draftsSettled,
	updateSeries,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";

/**
 * Puts a series of `value` along `labels` into the draft, as one Undo step, and settles
 * with how that went, and whether the draft's version or time axis made it take
 * nothing. A series the draft already holds at `address`, from another tab, is kept.
 */
export function addSeries(
	project: string,
	network: string,
	baseVersion: string,
	address: SeriesAddress,
	labels: readonly string[],
	value: ExtendedFloat,
	settled: (outcome: WriteOutcome, skipped: boolean) => void,
	createId?: string,
): void {
	const values = new Float64Array(labels.length).fill(Number(value));
	let operation: number | undefined;
	let skipped = false;
	useDraftUndo.getState().undoable(project, network, () => {
		operation = updateSeries(
			project,
			network,
			baseVersion,
			address,
			(part, at) => {
				if (
					part.baseVersion !== baseVersion ||
					(part.baseAxis !== undefined &&
						!axisCompatible(part.baseAxis, axisFingerprint(labels)))
				) {
					skipped = true;
					return part;
				}
				if (
					seriesAt(part.values, at) !== undefined ||
					seriesAt(part.changes, at) !== undefined
				)
					return part;
				const removed = part.removed && [...addressed(part.removed)];
				return {
					...part,
					baseAxis: part.baseAxis ?? axisFingerprint(labels),
					values: byComponent([...addressed(part.values ?? {}), [at, values]]),
					...(removed && {
						removed: byComponent(
							removed.filter(
								([each]) =>
									each.type !== at.type ||
									each.attribute !== at.attribute ||
									each.component !== at.component,
							),
						),
					}),
				};
			},
			(outcome) => {
				if (outcome === "stored") {
					settled(outcome, skipped);
					return;
				}
				// A refused edit stays queued for the next write, which would land it later;
				// a conflicted one the store has already taken out.
				if (outcome === "refused")
					useDraftUndo
						.getState()
						.dropStep(project, network, operation, (laters, before, now) =>
							withSeriesAs(laters, before, now, address),
						);
				// The store settles this edit before it takes the draft it found, so the
				// caller looks at the draft once it has.
				void draftsSettled().then(() => settled(outcome, skipped));
			},
			{ createId, reports: true },
		);
		return operation;
	});
}

/**
 * The snapshots `laters`, taken while an edit to the series at `address` was queued,
 * with that edit taken out: the series as `before` holds it. A snapshot with no series
 * part takes the part `before` rested on. Answers none when a later edit touched the
 * same series, since a snapshot cannot then be rebuilt without it; `now` is the draft
 * with the refused edit still in it.
 */
export function withSeriesAs(
	laters: readonly (DraftRecord | undefined)[],
	before: DraftRecord | undefined,
	now: DraftRecord | undefined,
	address: SeriesAddress,
): (DraftRecord | undefined)[] | undefined {
	const held = (record: DraftRecord | undefined) => {
		const part = seriesPart(record);
		return JSON.stringify([
			seriesAt(part?.changes, address) ?? null,
			seriesAt(part?.values, address) === undefined
				? null
				: Array.from(seriesAt(part?.values, address) ?? []),
			seriesAt(part?.removed, address) ?? null,
		]);
	};
	const touched = [...laters, now].some(
		(record, index, all) => index > 0 && held(all[index - 1]) !== held(record),
	);
	if (touched) return undefined;
	return laters.map((later) => withSeriesAsIn(later, before, address));
}

function withSeriesAsIn(
	later: DraftRecord | undefined,
	before: DraftRecord | undefined,
	address: SeriesAddress,
): DraftRecord | undefined {
	const was = seriesPart(before);
	const part =
		seriesPart(later) ??
		(was && {
			baseVersion: was.baseVersion,
			...(was.baseAxis && { baseAxis: was.baseAxis }),
			...(was.baseNames && { baseNames: was.baseNames }),
			changes: {},
		});
	if (part === undefined) return later;
	const same = (each: SeriesAddress) =>
		each.type === address.type &&
		each.attribute === address.attribute &&
		each.component === address.component;
	const replace = <T>(
		held: Parameters<typeof addressed<T>>[0] | undefined,
		kept: T | undefined,
	) =>
		byComponent<T>([
			...[...addressed(held ?? {})].filter(([each]) => !same(each)),
			...(kept === undefined ? [] : [[address, kept] as const]),
		]);
	const edited = {
		...part,
		changes: replace(part.changes, seriesAt(was?.changes, address)),
		...(part.values === undefined && was?.values === undefined
			? {}
			: { values: replace(part.values, seriesAt(was?.values, address)) }),
		...(part.removed === undefined && was?.removed === undefined
			? {}
			: { removed: replace(part.removed, seriesAt(was?.removed, address)) }),
	};
	return recordOf(componentPart(later), edited, constraintPart(later));
}
