import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useRef } from "react";
import type { CellRange } from "@/components/data-grid";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	filledCells,
	type GridCell,
	planCells,
	type SkippedCells,
	type TypeSeries,
} from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import { toast } from "@/ui/toast";

const LISTED = 8;

function notWritten(skipped: readonly SkippedCells[]) {
	const count = skipped.reduce((sum, each) => sum + each.cells, 0);
	return plural(count, {
		one: "# cell not written",
		other: "# cells not written",
	});
}

function SkippedList({ skipped }: { skipped: readonly SkippedCells[] }) {
	const { t, i18n } = useLingui();
	const more = i18n.number(skipped.length - LISTED);
	return (
		<ul aria-label={t`Not written`} className="flex flex-col gap-0.5">
			{skipped.slice(0, LISTED).map(({ key, reason }) => (
				<li key={`${key}/${reason}`} className="flex gap-1.5">
					<span className="shrink-0 font-medium text-foreground">{key}</span>
					<span>{reason}</span>
				</li>
			))}
			{skipped.length > LISTED && <li>{t`and ${more} more`}</li>}
		</ul>
	);
}

// What a range writes into the draft; none on an earlier version.
export function useRangeWrites({
	editing,
	rows,
	fields,
	series,
}: {
	editing: EditScope | undefined;
	rows: readonly DraftRow[];
	fields: readonly FieldDescription[];
	series: TypeSeries;
}):
	| {
			clear: (range: CellRange) => void;
			fillDown: (range: CellRange) => void;
	  }
	| undefined {
	const { t } = useLingui();
	// Each fill's toast whose Undo still works, to its watch's unsubscribe. A closed
	// toast stays mounted through its exit, so its Undo checks it is still here.
	const fills = useRef(new Map<string, () => void>());
	const forget = (id: string) => {
		fills.current.get(id)?.();
		fills.current.delete(id);
	};
	const close = (id: string) => {
		forget(id);
		toast.close(id);
	};
	// On an earlier version, or another page, a fill's Undo would take back a change
	// the person can no longer see.
	const editable = editing !== undefined;
	useEffect(() => {
		if (!editable) return;
		const shown = fills.current;
		return () => {
			for (const [id, stop] of [...shown]) {
				stop();
				shown.delete(id);
				toast.close(id);
			}
		};
	}, [editable]);
	if (editing === undefined) return undefined;
	const write = (
		cells: readonly GridCell[],
		fromSource: readonly SkippedCells[] = [],
	) => {
		const planned = planCells(cells, rows, fields, series);
		const { writes } = planned;
		return {
			count: writes.length,
			undo: writes.length > 0 ? editing.editCells(writes) : undefined,
			skipped: [...fromSource, ...planned.skipped],
		};
	};
	const warn = (skipped: readonly SkippedCells[]) => {
		if (skipped.length === 0) return;
		toast.add({
			title: notWritten(skipped),
			description: <SkippedList skipped={skipped} />,
			type: "warning",
		});
	};
	return {
		clear: ({ rowIds, colIds }) => {
			// One drafted cell is put back, as Delete on a cell does without a range.
			const [rowId, ...otherRows] = rowIds;
			const [colId, ...otherCols] = colIds;
			const lone = rows.find((row) => row.key === rowId);
			if (
				otherRows.length === 0 &&
				otherCols.length === 0 &&
				colId !== undefined &&
				lone?.changed.includes(colId)
			) {
				editing.revert(lone, colId);
				return;
			}
			const { skipped } = write(
				rowIds.flatMap((rowId) =>
					colIds.map((colId) => ({ rowId, colId, text: "" })),
				),
			);
			warn(skipped);
		},
		fillDown: (range) => {
			const filled = filledCells(range, rows, fields, series);
			const { count, undo, skipped } = write(filled.cells, filled.skipped);
			if (count === 0) {
				warn(skipped);
				return;
			}
			// A fill that empties the draft has no Undo, as any edit that empties it.
			const id: string = toast.add({
				title: plural(count, {
					one: "Filled # cell",
					other: "Filled # cells",
				}),
				...(skipped.length > 0 && {
					description: (
						<>
							<p>{notWritten(skipped)}</p>
							<SkippedList skipped={skipped} />
						</>
					),
					type: "warning",
				}),
				...(undo !== undefined && {
					actionProps: {
						children: t`Undo`,
						onClick: () => {
							if (!fills.current.has(id)) return;
							close(id);
							undo.undo();
						},
					},
					onClose: () => forget(id),
				}),
			});
			if (undo !== undefined) {
				fills.current.set(
					id,
					undo.onStale(() => close(id)),
				);
			}
		},
	};
}
