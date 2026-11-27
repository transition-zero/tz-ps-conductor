import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import {
	axisFingerprint,
	extendedFloat,
	type SeriesAddress,
	type SeriesCells,
	seriesAt,
} from "@/features/drafts/series-draft";
import { updateSeries } from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import {
	withCells,
	withoutCells,
	withValues,
} from "@/features/series/cell-edits";

export interface SeriesWrites {
	// One draft change, which one Undo takes back; answers whether the draft changed.
	// `unless` holds writes that changed nothing as the edit began, written wherever
	// the step shows another value by the time the write lands: its typed cell, else the
	// draft's whole series, else `under` (the saved or static value, as text).
	write: (
		cells: Readonly<SeriesCells>,
		unless?: Readonly<Record<string, { text: string; under: string }>>,
	) => boolean;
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
	return useMemo(() => {
		const at = { type, attribute, component };
		const undoable = (change: () => number | undefined, keepEmptied = false) =>
			useDraftUndo.getState().undoable(project, network, change, keepEmptied);
		const axis = axisFingerprint(labels);
		return {
			write: (cells, unless = {}) => {
				if (Object.keys(cells).length + Object.keys(unless).length === 0)
					return false;
				const conditional = Object.keys(unless).length > 0;
				const step = undoable(() =>
					updateSeries(
						project,
						network,
						baseVersion,
						at,
						(part, there) => {
							const held = seriesAt(part.changes, there);
							const whole = seriesAt(part.values, there);
							const shows = (index: string, under: string) => {
								const at = Number(index);
								return (
									held?.[index] ??
									(whole !== undefined && at < whole.length
										? String(extendedFloat(whole[at] ?? Number.NaN))
										: under)
								);
							};
							const since = Object.entries(unless).flatMap(
								([index, { text, under }]) =>
									shows(index, under) === text ? [] : [[index, text] as const],
							);
							return withCells(
								part,
								there,
								{ ...cells, ...Object.fromEntries(since) },
								axis,
							);
						},
						undefined,
						{ createId, conditional },
					),
				);
				return step !== undefined;
			},
			revert: (indices, saved = {}) =>
				undoable(
					() =>
						updateSeries(
							project,
							network,
							baseVersion,
							at,
							(part, there) =>
								withValues(
									withoutCells(part, there, indices, axis),
									there,
									saved,
									axis,
								),
							undefined,
							{ createId },
						),
					true,
				),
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
	]);
}
