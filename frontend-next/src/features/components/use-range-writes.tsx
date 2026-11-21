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
	// A fill's Undo is closed with the grid that made it: on an earlier version, or
	// another page, it would take back a change the person can no longer see.
	const undoToasts = useRef(new Set<string>());
	const editable = editing !== undefined;
	useEffect(() => {
		if (!editable) return;
		const shown = undoToasts.current;
		return () => {
			for (const id of shown) toast.close(id);
			shown.clear();
		};
	}, [editable]);
	if (editing === undefined) return undefined;
	const write = (
		cells: readonly GridCell[],
		fromSource: readonly SkippedCells[] = [],
	) => {
		const planned = planCells(cells, rows, fields, series);
		const { writes } = planned;
		const skipped = [...fromSource, ...planned.skipped];
		const undo = writes.length > 0 ? editing.editCells(writes) : undefined;
		if (skipped.length > 0) {
			const count = skipped.reduce((sum, each) => sum + each.cells, 0);
			toast.add({
				title: plural(count, {
					one: "# cell not written",
					other: "# cells not written",
				}),
				description: <SkippedList skipped={skipped} />,
				type: "warning",
			});
		}
		return { count: writes.length, undo };
	};
	return {
		clear: ({ rowIds, colIds }) => {
			write(
				rowIds.flatMap((rowId) =>
					colIds.map((colId) => ({ rowId, colId, text: "" })),
				),
			);
		},
		fillDown: (range) => {
			const { cells, skipped } = filledCells(range, rows, fields, series);
			const { count, undo } = write(cells, skipped);
			if (undo === undefined) return;
			const shown: string = toast.add({
				title: plural(count, {
					one: "Filled # cell",
					other: "Filled # cells",
				}),
				actionProps: {
					children: t`Undo`,
					onClick: () => {
						toast.close(shown);
						undo();
					},
				},
				onClose: () => {
					undoToasts.current.delete(shown);
				},
			});
			undoToasts.current.add(shown);
		},
	};
}
