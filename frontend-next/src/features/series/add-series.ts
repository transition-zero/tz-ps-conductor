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
	axisFingerprint,
	byComponent,
	matchAxis,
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
						matchAxis(part.baseAxis, axisFingerprint(labels)) === "changed")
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
						.dropStep(project, network, operation, (later, before) =>
							withSeriesAs(later, before, address),
						);
				// The store settles this edit before it takes the draft it found, so the
				// caller looks at the draft once it has.
				void draftsSettled().then(() => settled(outcome, skipped));
			},
		);
		return operation;
	});
}

// `later` with the series at `address` as `before` holds it, so a snapshot taken while
// an Add series was queued does not hold it.
function withSeriesAs(
	later: DraftRecord | undefined,
	before: DraftRecord | undefined,
	address: SeriesAddress,
): DraftRecord | undefined {
	const part = seriesPart(later);
	if (part === undefined) return later;
	const was = seriesPart(before);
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
