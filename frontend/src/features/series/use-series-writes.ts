import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import {
	axisFingerprint,
	type SeriesAddress,
	type SeriesCells,
} from "@/features/drafts/series-draft";
import { readDraftRecord, updateSeries } from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import type { UsageEvents } from "@/features/product-tips/events";
import { tokenOrNothing } from "@/features/product-tips/track";
import {
	type Unless,
	withRevert,
	withWrite,
} from "@/features/series/cell-edits";
import { useSeriesEditTracking } from "@/features/series/use-series-edit-tracking";

export type TypedVia = Extract<
	UsageEvents["series_edited"]["via"],
	"cell" | "paste"
>;

export interface SeriesWrites {
	// One draft change, which one Undo takes back. Answers whether this tab's draft
	// changed, and whether the write applied where it landed in the stored draft.
	// `unless` holds writes that changed nothing as the edit began, written wherever
	// the step shows another value by the time the write lands: its typed cell, else the
	// draft's whole series, else `under` (the saved or static value, as text).
	write: (
		cells: Readonly<SeriesCells>,
		unless?: Readonly<Record<string, Unless>>,
		via?: TypedVia,
	) => { changed: boolean; landed: Promise<boolean> };
	// Takes out the typed cells at `indices`, and sets `saved` (each step's saved
	// value) wherever the draft's whole series covers the step with another value, as
	// one draft change. Its Undo outlives a draft the change empties, until anything
	// else writes.
	revert: (
		indices: readonly string[],
		saved?: Readonly<Record<string, ExtendedFloat>>,
	) => void;
	// Writes again an edit whose write failed, and records no step for Undo.
	retry: () => void;
}

/**
 * Cell edits to the series at `address`, made on `baseVersion` along `labels`: a write
 * whose draft rests on another version or axis, or no longer holds the create it began
 * on, writes nothing.
 */
export function useSeriesWrites({
	project,
	network,
	baseVersion,
	address,
	labels,
	createId,
}: {
	project: string;
	network: string;
	baseVersion: string;
	address: SeriesAddress;
	labels: readonly string[];
	// The draft's create of the component, where it creates it.
	createId?: string;
}): SeriesWrites {
	const { type, attribute, component } = address;
	const tracked = useSeriesEditTracking();
	return useMemo(() => {
		const at = { type, attribute, component };
		const undoable = (change: () => number | undefined, keepEmptied: boolean) =>
			useDraftUndo.getState().undoable(project, network, change, keepEmptied);
		const axis = axisFingerprint(labels);
		return {
			write: (cells, unless = {}, via = "cell") => {
				if (Object.keys(cells).length + Object.keys(unless).length === 0)
					return { changed: false, landed: Promise.resolve(false) };
				const conditional = Object.keys(unless).length > 0;
				let applied = false;
				let settle: (landed: boolean) => void = () => {};
				const landed = new Promise<boolean>((resolve) => {
					settle = resolve;
				});
				const count = Object.keys(cells).length + Object.keys(unless).length;
				void landed.then((applied) => {
					if (applied)
						tracked({
							via,
							component_type: type,
							...(tokenOrNothing(attribute) !== undefined && { attribute }),
							cells: count,
						});
				});
				const before = readDraftRecord(project, network);
				undoable(
					() =>
						updateSeries(
							project,
							network,
							baseVersion,
							at,
							(part, there) => {
								const next = withWrite(part, there, cells, unless, axis);
								applied = next !== part;
								return next;
							},
							(outcome) => settle(outcome === "stored" && applied),
							{ createId, conditional },
						),
					false,
				);
				return {
					changed: readDraftRecord(project, network) !== before,
					landed,
				};
			},
			revert: (indices, saved = {}) => {
				undoable(
					() =>
						updateSeries(
							project,
							network,
							baseVersion,
							at,
							(part, there) => withRevert(part, there, indices, saved, axis),
							undefined,
							{ createId, conditional: true },
						),
					true,
				);
			},
			retry: () => {
				updateSeries(project, network, baseVersion, at, (part) => part);
			},
		};
	}, [
		project,
		network,
		baseVersion,
		type,
		attribute,
		component,
		labels,
		createId,
		tracked,
	]);
}
