import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import {
	createContext,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type {
	CellRange,
	DataGridMenuItem,
	PastedCell,
} from "@/components/data-grid";
import { SetCellsDialog } from "@/components/set-cells-dialog";
import { useReferenceNames } from "@/features/component-panel/use-reference-names";
import {
	rangeColumn,
	referencedColumn,
} from "@/features/components/range-column";
import { SkippedList } from "@/features/components/skipped-list";
import {
	type EditGrid,
	trackCellsEdited,
	trackUndone,
} from "@/features/components/track-edits";
import type {
	CellsSettled,
	EditScope,
	WriteUndo,
} from "@/features/components/use-edit-scope";
import {
	filledCells,
	type GridCell,
	isTrueFalse,
	notWritten,
	planCells,
	revertedCells,
	type SkippedCells,
	spaceTicks,
	stepsOf,
	type TypeSeries,
	tickedCells,
	tickId,
} from "@/features/components/utils";
import {
	breaksInPaste,
	isExpressionField,
	isMultilineField,
} from "@/features/constraints/constraint-fields";
import type { DraftRow } from "@/features/drafts/draft";
import {
	axisFingerprint,
	removeSeriesEach,
} from "@/features/drafts/series-draft";
import { type SeriesRefusal, updateSeriesAt } from "@/features/drafts/store";
import { writeSettled } from "@/features/series/write-settled";
import { unguardFormula } from "@/lib/formula-guard";
import { toast } from "@/ui/toast";

interface Written {
	written: { rowId: string; colId: string }[];
	count: number;
	undo: WriteUndo | undefined;
	skipped: SkippedCells[];
	// Of `skipped`, the cells a rule refused, as a replay can: the type's own rules or a
	// field's allowed values.
	ruled: SkippedCells[];
	settled?: Promise<CellsSettled>;
}

type SetCells = (range: CellRange, text: string) => void;

const NO_COLUMNS: readonly string[] = [];
const NO_FIELDS: readonly FieldDescription[] = [];
const NO_TOKENS: ReadonlyMap<string, string> = new Map();

export interface TypeNoun {
	one: string;
	other: string;
}

// Any tick, shown or not, stops the range counting, so a filter that hides every tick
// leaves no Delete.
function rowsToDelete(
	range: CellRange,
	rows: readonly DraftRow[],
	ticked: readonly string[],
	shownTicked: readonly string[],
): DraftRow[] {
	const ticks = ticked.length > 0 ? new Set(shownTicked) : undefined;
	const covered = new Set(range.rowIds);
	return rows.filter(
		(row) =>
			(ticks === undefined ? covered : ticks).has(tickId(row)) &&
			row.status !== "deleted",
	);
}

// Set selected cells…, for an editor's Ctrl/Cmd+Enter.
export const SetCellsContext = createContext<SetCells | undefined>(undefined);

export interface RangeWrites {
	clear: (range: CellRange) => void;
	set: SetCells;
	fillDown: (range: CellRange) => void;
	paste: (
		cells: PastedCell[],
		dropped: number,
	) =>
		| {
				cells: { rowId: string; colId: string }[];
				wrote:
					| boolean
					| Promise<boolean | readonly { rowId: string; colId: string }[]>;
		  }
		| undefined;
	space: (range: CellRange) => boolean;
	menuItems: (range: CellRange) => DataGridMenuItem[][];
	// The Set selected cells dialog, mounted beside the grid.
	dialog: ReactNode;
}

// What a range writes into the draft; none on an earlier version.
export function useRangeWrites({
	editing,
	grid = "components",
	rows,
	fields,
	series,
	draftSeries,
	timesteps,
	timestepsFailed = false,
	ticked,
	shownTicked,
	noun,
	onEditRow,
	onDuplicateRow,
	onDeleteRows,
	onRestoreRow,
}: {
	onEditRow?: (row: DraftRow) => void;
	onDuplicateRow?: (row: DraftRow) => void;
	onDeleteRows?: (rows: DraftRow[]) => void;
	onRestoreRow?: (row: DraftRow) => void;
	editing: EditScope | undefined;
	grid?: EditGrid;
	rows: readonly DraftRow[];
	fields: readonly FieldDescription[];
	series: TypeSeries;
	// The series of `series` that only the draft holds; their removal leaves no marker.
	draftSeries: TypeSeries;
	timesteps?: readonly string[];
	timestepsFailed?: boolean;
	ticked: readonly string[];
	shownTicked: readonly string[];
	noun: TypeNoun;
}): RangeWrites | undefined {
	const { t, i18n } = useLingui();
	const [setting, setSetting] = useState<CellRange>();
	// Counts every change of the scope's key, so a menu Paste whose clipboard read
	// began in one scope writes nothing once any other has been shown, though the
	// page has come back to the first.
	const [scopeKey, setScopeKey] = useState({
		key: editing?.key,
		generation: 0,
	});
	if (scopeKey.key !== editing?.key) {
		setScopeKey({ key: editing?.key, generation: scopeKey.generation + 1 });
		setSetting(undefined);
	}
	const { generation } = scopeKey;
	// A menu Paste writes once the clipboard is read, through the scope shown then if
	// it is the one it started in, and onto the rows and fields shown then.
	const shown = useRef({
		editing,
		rows,
		fields,
		series,
		draftSeries,
		timesteps,
		timestepsFailed,
		generation,
	});
	useLayoutEffect(() => {
		shown.current = {
			editing,
			rows,
			fields,
			series,
			draftSeries,
			timesteps,
			timestepsFailed,
			generation,
		};
	});
	const left = useRef(false);
	useLayoutEffect(() => {
		left.current = false;
		return () => {
			left.current = true;
			shown.current = { ...shown.current, editing: undefined };
		};
	}, []);
	// Each toast whose Undo still works, to its watch's unsubscribe. A closed toast
	// stays mounted through its exit, so its Undo checks it is still here.
	const undos = useRef(new Map<string, () => void>());
	const forget = (id: string) => {
		undos.current.get(id)?.();
		undos.current.delete(id);
	};
	const close = (id: string) => {
		forget(id);
		toast.close(id);
	};
	// On an earlier version, or another page, a toast's Undo would take back a change
	// the person can no longer see.
	const editable = editing !== undefined;
	useEffect(() => {
		if (!editable) return;
		const shown = undos.current;
		return () => {
			for (const [id, stop] of [...shown]) {
				stop();
				shown.delete(id);
				toast.close(id);
			}
		};
	}, [editable]);
	// The names a reference column offers are read only while the dialog holds one.
	const columns = setting?.colIds ?? NO_COLUMNS;
	const tokens = editing?.tokens ?? NO_TOKENS;
	const referenced = referencedColumn(columns, fields, tokens);
	const read = useMemo(
		() => (referenced === undefined ? NO_FIELDS : [referenced]),
		[referenced],
	);
	const names = useReferenceNames(editing, read).get(referenced?.name ?? "");
	const type = editing?.type ?? "";
	const column = useMemo(() => {
		const found = rangeColumn(columns, fields, tokens, i18n, names);
		const [name] = columns.filter(
			(colId) =>
				isExpressionField(type, colId) || isMultilineField(type, colId),
		);
		return found?.kind !== "text" || name === undefined
			? found
			: {
					...found,
					pasteCheck: (text: string) =>
						breaksInPaste(type, name, text)
							? t`${name} spans several lines`
							: undefined,
				};
	}, [columns, fields, tokens, i18n, names, type, t]);
	const target = useMemo(
		() =>
			setting === undefined || column === undefined
				? undefined
				: { cells: setting.rowIds.length * setting.colIds.length, column },
		[setting, column],
	);
	if (editing === undefined) return undefined;

	const write = (
		cells: readonly GridCell[],
		fromSource: readonly SkippedCells[] = [],
		checkboxesOnly = false,
		listUnwritable = false,
	): Written => {
		const now = shown.current;
		const { writes, skipped, ruled, accepted } = planCells(
			cells,
			now.rows,
			now.fields,
			now.series,
			{ checkboxesOnly, listUnwritable, rules: now.editing ?? editing },
		);
		const result =
			writes.length > 0
				? (now.editing ?? editing).editCells(writes)
				: undefined;
		return {
			written: accepted,
			count: writes.length,
			undo: result?.undo,
			skipped: [...fromSource, ...skipped],
			ruled,
			settled: result?.settled,
		};
	};
	const warn = (
		skipped: readonly SkippedCells[],
		note?: string,
		limited = false,
	) => {
		if (skipped.length === 0) {
			if (note !== undefined) toast.add({ title: note, type: "warning" });
			return;
		}
		toast.add({
			title: notWritten(skipped),
			description: (
				<>
					<SkippedList skipped={skipped} limited={limited} />
					{note !== undefined && <p>{note}</p>}
				</>
			),
			type: "warning",
		});
	};
	// One toast for a write: its count, any cells it left out, and an Undo bound to
	// its own step. A write that empties the draft has no Undo, as any edit that
	// empties it.
	const announce = (
		title: string,
		{ count, undo: held, skipped }: Written,
		note?: string,
	) => {
		// A write that settles late can find its step already replaced, or its page gone,
		// where only what it left out is still worth saying.
		const undo = held?.current() ? held : undefined;
		if (count === 0 || left.current) {
			warn(skipped, note);
			return;
		}
		const id: string = toast.add({
			title,
			...(skipped.length > 0
				? {
						description: (
							<>
								<p>{notWritten(skipped)}</p>
								<SkippedList skipped={skipped} limited />
								{note !== undefined && <p>{note}</p>}
							</>
						),
						type: "warning",
					}
				: {
						description: note,
						...(note !== undefined && { type: "warning" }),
					}),
			...(undo !== undefined && {
				actionProps: {
					children: t`Undo`,
					onClick: () => {
						if (!undos.current.has(id)) return;
						close(id);
						undo.undo();
						trackUndone("undo_toast");
					},
				},
				onClose: () => forget(id),
			}),
		});
		if (undo !== undefined) {
			undos.current.set(
				id,
				undo.onStale(() => close(id)),
			);
		}
	};
	// The write as it settled, the cells it refused listed with those it skipped.
	const once = (written: Written, then: (settled: Written) => void) => {
		if (written.settled === undefined) {
			then(written);
			return;
		}
		void written.settled.then(({ count, refused }) => {
			then({
				...written,
				count,
				undo: count === 0 ? undefined : written.undo,
				skipped: [...written.skipped, ...refused],
				ruled: [...written.ruled, ...refused],
			});
		});
	};
	const allCells = ({ rowIds, colIds }: CellRange, text: string) =>
		rowIds.flatMap((rowId) => colIds.map((colId) => ({ rowId, colId, text })));
	const holdsTrueFalse = (range: CellRange) =>
		fields.some(
			(each) =>
				isTrueFalse(each) &&
				!each.is_output &&
				range.colIds.includes(each.name),
		);
	const tick = (range: CellRange, mode: boolean | "toggle") => {
		const cells = tickedCells(range, rows, fields, series, mode);
		once(write(cells, [], true, true), ({ skipped, count }) => {
			trackCellsEdited(editing.type, "tick", count, grid);
			warn(skipped, undefined, count > 0);
		});
	};

	const seriesCells = ({ rowIds, colIds }: CellRange) => {
		const now = shown.current;
		const byId = new Map(now.rows.map((row) => [tickId(row), row]));
		const editable = now.fields.filter((field) => !field.is_output);
		return rowIds.flatMap((rowId) => {
			const row = byId.get(rowId);
			if (row === undefined || row.status === "deleted") return [];
			return editable
				.filter(
					(field) =>
						colIds.includes(field.name) &&
						stepsOf(now.series, field.name, row.key) !== undefined,
				)
				.map((field) => ({ row, field: field.name }));
		});
	};
	const removeSeriesCells = (
		cells: readonly { row: DraftRow; field: string }[],
	) => {
		const scope = shown.current.editing ?? editing;
		const { timesteps: axis, timestepsFailed: axisFailed } = shown.current;
		if (axisFailed) {
			toast.add({
				title: t`The series were not removed: the time axis could not be read.`,
				type: "error",
			});
			return;
		}
		const addresses = cells.map(({ row, field }) => ({
			type: scope.type,
			attribute: field,
			component: row.key,
		}));
		const heldAtBase = cells.map(
			({ row, field }) =>
				stepsOf(shown.current.draftSeries, field, row.key) === undefined,
		);
		let refusal: SeriesRefusal | undefined;
		void writeSettled(
			scope.project,
			scope.name,
			addresses,
			(settle) =>
				updateSeriesAt(
					scope.project,
					scope.name,
					scope.base,
					addresses,
					(part, ats) =>
						removeSeriesEach(
							part,
							ats.map((at, index) => [at, heldAtBase[index] ?? true] as const),
						),
					(outcome, reason) => {
						refusal = reason;
						settle(outcome);
					},
					{
						reports: true,
						...(axis !== undefined && {
							axis: axisFingerprint(axis),
						}),
					},
				),
			true,
		).then((outcome) => {
			toast.add(
				outcome === "stored"
					? {
							title: plural(cells.length, {
								one: "Removed # series",
								other: "Removed # series",
							}),
						}
					: {
							title:
								refusal === "version" || refusal === "axis"
									? t`Changes are off: the draft rests on another version or time axis. Save or discard the draft first.`
									: outcome === "changed"
										? t`The series were not removed: the draft changed while they waited.`
										: t`The series were not removed: they were not saved to your draft.`,
							type: "error",
						},
			);
		});
	};

	// Text set into a range says nothing of a cell that does not take it, once any
	// does, but lists a cell a rule refused.
	const set: SetCells = (range, text) => {
		once(write(allCells(range, text)), ({ skipped, ruled, count }) => {
			trackCellsEdited(editing.type, "set_cells", count, grid);
			warn(count === 0 ? skipped : ruled, undefined, count > 0);
		});
	};

	return {
		clear: (range) => {
			const removed = seriesCells(range);
			// A change that empties the draft drops its Undo history. A saved series leaves a
			// removal marker, so its removal goes first; a series only the draft holds keeps
			// the draft from emptying until it goes, so the clear goes first, and the
			// removal keeps the history though it empties the draft.
			const marks = removed.some(
				({ row, field }) =>
					stepsOf(shown.current.draftSeries, field, row.key) === undefined,
			);
			if (marks) removeSeriesCells(removed);
			const held = new Set(
				removed.map(({ row, field }) => `${tickId(row)}\n${field}`),
			);
			const written = write(
				allCells(range, "").filter(
					({ rowId, colId }) => !held.has(`${rowId}\n${colId}`),
				),
			);
			if (!marks && removed.length > 0) removeSeriesCells(removed);
			once(written, ({ skipped, count }) => {
				trackCellsEdited(editing.type, "clear", count, grid);
				warn(skipped, undefined, count > 0);
			});
		},
		set,
		fillDown: (range) => {
			const filled = filledCells(range, rows, fields, series);
			once(write(filled.cells, filled.skipped), (written) => {
				const { count } = written;
				trackCellsEdited(editing.type, "fill_down", count, grid);
				announce(
					plural(count, {
						one: "Filled # cell",
						other: "Filled # cells",
					}),
					written,
				);
			});
		},
		paste: (cells, dropped) => {
			if (
				shown.current.editing === undefined ||
				shown.current.generation !== generation
			) {
				return undefined;
			}
			const written = write(
				cells.map((cell) => ({ ...cell, text: unguardFormula(cell.text) })),
				[],
				false,
				true,
			);
			once(written, (settled) => {
				const { count } = settled;
				trackCellsEdited(editing.type, "paste", count, grid);
				announce(
					plural(count, {
						one: "Pasted into # cell",
						other: "Pasted into # cells",
					}),
					settled,
					dropped > 0
						? plural(dropped, {
								one: "# pasted cell past the grid's edge left out.",
								other: "# pasted cells past the grid's edge left out.",
							})
						: undefined,
				);
			});
			const keys = new Map(
				shown.current.rows.map((row) => [tickId(row), row.key]),
			);
			return {
				cells: written.written,
				wrote:
					written.settled?.then(({ count, refused }) =>
						count === 0
							? []
							: written.written.filter(
									({ rowId }) =>
										!refused.some(({ key }) => key === keys.get(rowId)),
								),
					) ?? written.count > 0,
			};
		},
		space: (range) => {
			if (!holdsTrueFalse(range)) return false;
			tick(range, "toggle");
			return true;
		},
		menuItems: (range) => {
			const reverted = revertedCells(
				range,
				rows,
				editing.revertible,
				editing.revertsNames,
			);
			const ticks = holdsTrueFalse(range);
			const spaced = !ticks || spaceTicks(range, rows, fields, series);
			const space = t`Space`;
			const deleting = rowsToDelete(range, rows, ticked, shownTicked);
			const { one: item, other: items } = noun;
			const only =
				range.rowIds.length === 1
					? rows.find((row) => tickId(row) === range.rowIds[0])
					: undefined;
			const rowItems =
				only === undefined
					? []
					: only.status === "deleted"
						? onRestoreRow === undefined
							? []
							: [
									{
										label: t`Restore row`,
										onSelect: () => {
											onRestoreRow(only);
											trackUndone("revert_row");
										},
									},
								]
						: onEditRow === undefined || onDuplicateRow === undefined
							? []
							: [
									{ label: t`Edit…`, onSelect: () => onEditRow(only) },
									{
										label: t`Duplicate…`,
										onSelect: () => onDuplicateRow(only),
									},
								];
			return [
				...(rowItems.length === 0 ? [] : [rowItems]),
				[
					{
						label: t`Set selected cells…`,
						// Almost no value fits columns of more than one type, so the range
						// is set a column at a time, or pasted into.
						disabled:
							rangeColumn(range.colIds, fields, tokens, i18n, names) ===
							undefined,
						onSelect: () => setSetting(range),
					},
					{
						label: t`Tick`,
						...(ticks && spaced && { shortcut: space }),
						disabled: !ticks,
						onSelect: () => tick(range, true),
					},
					...(ticks
						? [
								{
									label: t`Untick`,
									...(!spaced && { shortcut: space }),
									onSelect: () => tick(range, false),
								},
							]
						: []),
				],
				[
					...(reverted.length === 0
						? []
						: [
								{
									label: plural(reverted.length, {
										one: "Revert # cell",
										other: "Revert # cells",
									}),
									onSelect: () => {
										editing.revertCells(reverted);
										trackUndone("revert_cells", reverted.length);
									},
								},
							]),
					...(deleting.length === 0
						? []
						: [
								{
									label: plural(deleting.length, {
										one: `Delete # ${item}`,
										other: `Delete # ${items}`,
									}),
									variant: "destructive" as const,
									disabled: onDeleteRows === undefined,
									onSelect: () => onDeleteRows?.(deleting),
								},
							]),
				],
			];
		},
		dialog: (
			<SetCellsDialog
				target={target}
				onClose={() => setSetting(undefined)}
				onSet={(text) => {
					if (setting !== undefined) set(setting, text);
				}}
			/>
		),
	};
}
