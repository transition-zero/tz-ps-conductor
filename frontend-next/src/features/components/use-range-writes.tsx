import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useState } from "react";
import type {
	CellRange,
	DataGridMenuItem,
	PastedCell,
} from "@/components/data-grid";
import { SetCellsDialog } from "@/features/components/set-cells-dialog";
import type { EditScope } from "@/features/components/use-edit-scope";
import {
	type CellWrite,
	filledCells,
	isTrueFalse,
	planCells,
	revertedCells,
	type SkippedCells,
	type TypeSeries,
	tickedCells,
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

export interface RangeWrites {
	clear: (range: CellRange) => void;
	fillDown: (range: CellRange) => void;
	paste: (cells: PastedCell[], dropped: number) => void;
	space: (range: CellRange) => boolean;
	menuItems: (range: CellRange) => DataGridMenuItem[][];
	// The Set selected cells dialog, mounted beside the grid.
	dialog: ReactNode;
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
}): RangeWrites | undefined {
	const { t } = useLingui();
	const [setting, setSetting] = useState<CellRange>();
	if (editing === undefined) return undefined;

	const undoable = (title: string, undo: () => void) => {
		const shown = toast.add({
			title,
			actionProps: {
				children: t`Undo`,
				onClick: () => {
					toast.close(shown);
					undo();
				},
			},
		});
	};
	const commit = (writes: readonly CellWrite[]) =>
		writes.length > 0 ? editing.editCells(writes) : undefined;
	const write = (cells: readonly PastedCell[]) => {
		const { writes, skipped } = planCells(cells, rows, fields, series);
		const undo = commit(writes);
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
	const allCells = ({ rowIds, colIds }: CellRange, text: string) =>
		rowIds.flatMap((rowId) => colIds.map((colId) => ({ rowId, colId, text })));
	const holdsTrueFalse = (range: CellRange) =>
		fields.some(
			(each) => isTrueFalse(each) && range.colIds.includes(each.name),
		);
	const tick = (range: CellRange, mode: boolean | "toggle") => {
		write(tickedCells(range, rows, fields, series, mode));
	};

	return {
		clear: (range) => {
			write(allCells(range, ""));
		},
		fillDown: (range) => {
			const { count, undo } = write(filledCells(range, rows, series));
			if (undo === undefined) return;
			undoable(
				plural(count, { one: "Filled # cell", other: "Filled # cells" }),
				undo,
			);
		},
		paste: (cells, dropped) => {
			const { count, undo } = write(cells);
			if (undo === undefined) {
				toast.add({
					title: t`Nothing pasted: those cells can't take that value`,
					type: "error",
				});
				return;
			}
			const shown = toast.add({
				title: plural(count, {
					one: "Pasted into # cell",
					other: "Pasted into # cells",
				}),
				description:
					dropped > 0
						? plural(dropped, {
								one: "# pasted cell past the last row left out.",
								other: "# pasted cells past the last row left out.",
							})
						: undefined,
				actionProps: {
					children: t`Undo`,
					onClick: () => {
						toast.close(shown);
						undo();
					},
				},
			});
		},
		space: (range) => {
			if (!holdsTrueFalse(range)) return false;
			tick(range, "toggle");
			return true;
		},
		menuItems: (range) => {
			const reverted = revertedCells(range, rows);
			const ticks = holdsTrueFalse(range);
			return [
				[
					{
						label: t`Set selected cells…`,
						onSelect: () => setSetting(range),
					},
					{
						label: t`Tick`,
						shortcut: t`Space`,
						disabled: !ticks,
						onSelect: () => tick(range, true),
					},
					{
						label: t`Untick`,
						disabled: !ticks,
						onSelect: () => tick(range, false),
					},
				],
				reverted.length === 0
					? []
					: [
							{
								label: plural(reverted.length, {
									one: "Revert # cell",
									other: "Revert # cells",
								}),
								onSelect: () => {
									commit(reverted);
								},
							},
						],
			];
		},
		dialog: (
			<SetCellsDialog
				cells={
					setting === undefined
						? undefined
						: setting.rowIds.length * setting.colIds.length
				}
				onClose={() => setSetting(undefined)}
				onSet={(text) => {
					if (setting !== undefined) write(allCells(setting, text));
				}}
			/>
		),
	};
}
