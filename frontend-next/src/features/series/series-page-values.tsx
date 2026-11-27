import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	createContext,
	type Ref,
	use,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type CellRange,
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridEditorProps,
	type DataGridHandle,
	type DataGridMenuItem,
	type DataGridOwnMenuItems,
	type PastedCell,
} from "@/components/data-grid";
import { SetCellsDialog } from "@/features/components/set-cells-dialog";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import type { DraftRow } from "@/features/drafts/draft";
import {
	axisFingerprint,
	readValue,
	type SeriesAddress,
	type SeriesCells,
	type SeriesDraft,
	seriesAt,
} from "@/features/drafts/series-draft";
import {
	type SeriesRefusal,
	updateSeries,
	updateSeriesAt,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { invalidCells } from "@/features/drafts/utils";
import { timestepLabel } from "@/features/networks/time-axis/timesteps";
import {
	cellText,
	reverts,
	type Unless,
	withRevert,
	withValues,
	withWrite,
} from "@/features/series/cell-edits";
import {
	type BadCell,
	SeriesProblems,
} from "@/features/series/series-problems";
import { shownNumber } from "@/lib/format-number";
import { unguardFormula } from "@/lib/formula-guard";
import { Button } from "@/ui/button";
import { PlusIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

/** One component's column: what it shows, its draft's typed cells and its static value. */
export interface SeriesPageColumn {
	row: DraftRow;
	colour: string;
	held: boolean;
	shown: readonly (ExtendedFloat | undefined)[];
	cells: SeriesCells | undefined;
	fallback: ExtendedFloat | undefined;
	// The component's static value, which Add series starts from, a removal's included.
	staticValue: ExtendedFloat | undefined;
	// The version's saved series, and the whole series the draft puts in its place.
	saved: readonly ExtendedFloat[] | undefined;
	replacement: ArrayLike<number> | undefined;
	// Whether the version holds a series for it, one the draft removes included.
	versionHolds: boolean;
}

interface ValueRow {
	id: string;
	index: number;
	label: string;
	values: Record<string, ExtendedFloat | undefined>;
	// The draft's typed text, by component, where it edits the cell.
	typed: Record<string, string | undefined>;
}

// Text written into the draft, by component then timestep index.
type Typed = Record<string, Record<string, string>>;

// The create each component was edited on, or null where the draft did not create it:
// an edit that waits, such as an open dialog, holds them from its opening. A create
// with no id, as `frontend/` may write, stays bound by its name.
type Creates = Readonly<Record<string, string | null | undefined>>;

// The components a range write takes, as it opened: those holding a series then.
interface Frozen {
	keys: readonly string[];
	creates: Creates;
	versionHolds: Readonly<Record<string, boolean>>;
}

// Whether the series at `at` stands: the draft's own, or the version's it does not remove.
const stands = (
	draft: SeriesDraft,
	at: SeriesAddress,
	versionHolds: boolean,
) =>
	versionHolds
		? seriesAt(draft.removed, at) === undefined
		: seriesAt(draft.values, at) !== undefined ||
			Object.keys(seriesAt(draft.changes, at) ?? {}).length > 0;

// How the draft took a write, when it settles, with why where it refused.
export type SeriesPageOutcome = WriteOutcome | SeriesRefusal;

// Keyed by component (`key`), not by the grid's column id.
interface Editing {
	attribute: string;
	nameOf: (key: string) => string;
	writable: (key: string) => boolean;
	createsOf: (keys: readonly string[]) => Creates;
	freeze: (range: CellRange) => Frozen;
	// Answers how many cells it writes, and how the draft took them once it settles.
	write: (
		typed: Readonly<Typed>,
		creates?: Creates,
	) => { count: number; landed: Promise<SeriesPageOutcome> };
	set: (range: CellRange, text: string, frozen: Frozen) => void;
	revert: (ids: Readonly<Record<string, readonly string[]>>) => void;
	retry: () => void;
	textOf: (key: string, id: string) => string;
	// Starts a static component's series from its static value.
	start: (column: SeriesPageColumn) => void;
}

const SeriesPageValuesContext = createContext<Editing | undefined>(undefined);

const TIMESTEP = "timestep";

// A component's column id, apart from the timestep column's whatever its name.
const columnOf = (key: string) => `c:${key}`;
const keyOf = (colId: string) =>
	colId.startsWith("c:") ? colId.slice(2) : undefined;

const NO_CELLS: SeriesCells = {};

const stateOf = (typed: string | undefined) =>
	typed === undefined
		? "held"
		: readValue(typed) === undefined
			? "invalid"
			: "edited";

const rowIdOf = (row: ValueRow) => row.id;

export interface SeriesPageValuesProps {
	project: string;
	network: string;
	type: string;
	field: FieldDescription;
	labels: readonly string[];
	// The window's first timestep and the one past its last.
	start: number;
	end: number;
	columns: readonly SeriesPageColumn[];
	// The version the page reads at, which a write rests on.
	version: string;
	// The draft's series part; absent where the page is read-only.
	part: SeriesDraft | undefined;
	editable: boolean;
	// The timesteps of the bucket the chart's readout is on, the last excluded.
	hovered: { from: number; to: number } | null;
	compact: boolean;
	// Widens the time window to the whole axis, for a cell outside it.
	onReveal: () => void;
	ref?: Ref<DataGridHandle>;
}

/** The page's grid of values, one column a component, which edits into the draft. */
export function SeriesPageValues({
	project,
	network,
	type,
	field,
	labels,
	start,
	end,
	columns,
	version,
	editable,
	hovered,
	compact,
	onReveal,
	ref,
}: SeriesPageValuesProps) {
	const { t, i18n } = useLingui();
	const attribute = field.name;
	const rows = useMemo(
		() =>
			labels.slice(start, end).map((label, offset): ValueRow => {
				const index = start + offset;
				const id = String(index);
				// A component may be named `__proto__`.
				const values: Record<string, ExtendedFloat | undefined> =
					Object.create(null);
				const typed: Record<string, string | undefined> = Object.create(null);
				for (const column of columns) {
					values[column.row.key] = column.shown[index];
					typed[column.row.key] = column.cells?.[id];
				}
				return { id, index, label, values, typed };
			}),
		[labels, start, end, columns],
	);
	// Read through a ref, so a write does not rebuild the columns and close an editor.
	const current = useRef(columns);
	useLayoutEffect(() => {
		current.current = columns;
	});
	const [setting, setSetting] = useState<{
		range: CellRange;
		frozen: Frozen;
	}>();
	const [goTo, setGoTo] = useState<{ rowId: string; colId: string }>();

	const editing = useMemo((): Editing | undefined => {
		if (!editable) return undefined;
		const byKey = (key: string) =>
			current.current.find((column) => column.row.key === key);
		const writable = (key: string) => byKey(key)?.held === true;
		const textOf = (key: string, id: string) => {
			const column = byKey(key);
			const typed = column?.cells?.[id];
			if (typed !== undefined) return typed;
			const value = column?.shown[Number(id)];
			return value === undefined ? "" : String(value);
		};
		const createsOf = (keys: readonly string[]): Creates =>
			Object.fromEntries(
				keys.map((key) => {
					const row = byKey(key)?.row;
					return [key, row?.status === "created" ? row.id : null];
				}),
			);
		const address = (component: string): SeriesAddress => ({
			type,
			attribute,
			component,
		});
		const axis = axisFingerprint(labels);
		const notify = (outcome: SeriesPageOutcome) => {
			const title =
				outcome === "version"
					? t`The draft moved to another version, so the change was not made.`
					: outcome === "axis"
						? t`The draft's timesteps changed, so the change was not made.`
						: outcome === "gone"
							? t`A component the change wrote to has gone from the draft, so it was not made.`
							: outcome === "series"
								? t`Another tab changed which components hold a series, so the change was not made.`
								: undefined;
			if (title !== undefined) toast.add({ title, type: "warning" });
		};
		// One draft change over every column it touches, each bound to its own component,
		// so one Undo takes it back.
		const change = (
			keys: readonly string[],
			edit: (draft: SeriesDraft, at: SeriesAddress, key: string) => SeriesDraft,
			{
				creates = createsOf(keys),
				keepEmptied = false,
				conditional = false,
				refuse,
				settle,
			}: {
				creates?: Creates;
				keepEmptied?: boolean;
				conditional?: boolean;
				refuse?: (draft: SeriesDraft, ats: readonly SeriesAddress[]) => boolean;
				settle?: (outcome: SeriesPageOutcome) => void;
			} = {},
		) => {
			if (keys.length === 0) {
				settle?.("stored");
				return;
			}
			useDraftUndo.getState().undoable(
				project,
				network,
				() =>
					updateSeriesAt(
						project,
						network,
						version,
						keys.map(address),
						(draft, ats) =>
							ats.reduce(
								(each, at, index) =>
									edit(each, at, keys[index] ?? at.component),
								draft,
							),
						(outcome, reason) => {
							const shown = reason ?? outcome;
							notify(shown);
							settle?.(shown);
						},
						{
							createIds: keys.map((key) => creates[key]),
							conditional,
							refuse,
							axis,
						},
					),
				keepEmptied,
			);
		};
		// A cell the write leaves as it is when it begins is still written wherever the
		// step shows another value by the time the write lands.
		const write = (
			typed: Readonly<Typed>,
			creates?: Creates,
			frozen?: Frozen,
		) => {
			let settle: (outcome: SeriesPageOutcome) => void = () => {};
			const landed = new Promise<SeriesPageOutcome>((resolve) => {
				settle = resolve;
			});
			const changed: Typed = Object.create(null);
			const unless: Record<string, Record<string, Unless>> = Object.create(
				null,
			);
			let count = 0;
			for (const [key, cells] of Object.entries(typed)) {
				const column = byKey(key);
				if (column === undefined || (frozen === undefined && !column.held))
					continue;
				for (const [id, text] of Object.entries(cells)) {
					const next = cellText(text);
					count += 1;
					if (textOf(key, id) === next) {
						const under = column.saved?.[Number(id)] ?? column.fallback;
						const into = unless[key] ?? Object.create(null);
						unless[key] = into;
						into[id] = {
							text: next,
							under: under === undefined ? "" : String(under),
						};
						continue;
					}
					const into = changed[key] ?? Object.create(null);
					changed[key] = into;
					into[id] = next;
				}
			}
			const keys = [
				...new Set([...Object.keys(changed), ...Object.keys(unless)]),
			];
			change(
				keys,
				(draft, at, key) =>
					withWrite(draft, at, changed[key] ?? {}, unless[key] ?? {}, axis),
				{
					...(creates !== undefined && { creates }),
					conditional: Object.keys(unless).length > 0,
					// A range write takes the components that held a series as it opened, or
					// none of them.
					...(frozen !== undefined && {
						refuse: (draft: SeriesDraft, ats: readonly SeriesAddress[]) =>
							ats.some(
								(at, index) =>
									!stands(
										draft,
										at,
										frozen.versionHolds[keys[index] ?? ""] === true,
									),
							),
					}),
					settle,
				},
			);
			return { count, landed };
		};
		return {
			attribute,
			nameOf: (key) => byKey(key)?.row.body.name ?? key,
			writable,
			createsOf,
			freeze: (range) => {
				const keys = range.colIds
					.flatMap((colId) => keyOf(colId) ?? [])
					.filter(writable);
				return {
					keys,
					creates: createsOf(keys),
					versionHolds: Object.fromEntries(
						keys.map((key) => [key, byKey(key)?.versionHolds === true]),
					),
				};
			},
			write: (typed, creates) => write(typed, creates),
			set: (range, text, frozen) =>
				void write(
					Object.fromEntries(
						frozen.keys.map((key) => [
							key,
							Object.fromEntries(range.rowIds.map((id) => [id, text])),
						]),
					),
					frozen.creates,
					frozen,
				),
			revert: (ids) =>
				change(
					Object.keys(ids),
					(draft, at, key) => {
						const saved = byKey(key)?.saved;
						const steps = ids[key] ?? [];
						return withRevert(
							draft,
							at,
							steps,
							Object.fromEntries(
								steps.flatMap((id) => {
									const value = saved?.[Number(id)];
									return value === undefined ? [] : [[id, value]];
								}),
							),
							axis,
						);
					},
					// Queued even where it changes nothing here: the stored draft may differ.
					{ keepEmptied: true, conditional: true },
				),
			retry: () => {
				const [first] = current.current;
				if (first !== undefined)
					updateSeries(
						project,
						network,
						version,
						address(first.row.key),
						(draft) => draft,
					);
			},
			textOf,
			start: (column) => {
				if (column.staticValue === undefined) return;
				const value = Number(column.staticValue);
				change(
					[column.row.key],
					(draft, at) =>
						withValues(
							draft,
							at,
							new Float64Array(labels.length).fill(value),
							axis,
						),
					{
						// A series another tab gave it or brought back first is kept.
						refuse: (draft, [at]) =>
							at !== undefined && stands(draft, at, column.versionHolds),
					},
				);
			},
		};
	}, [editable, type, attribute, project, network, version, labels, t]);

	// The selected components that hold a series, which a range write takes.
	const stepsOf = (range: CellRange) =>
		editing === undefined
			? []
			: range.colIds
					.flatMap((colId) => keyOf(colId) ?? [])
					.filter(editing.writable);
	const fallbackOf = (key: string) =>
		columns.find((column) => column.row.key === key)?.fallback;
	// Each selected component's steps that Revert changes.
	const reverted = (range: CellRange): Record<string, string[]> =>
		Object.fromEntries(
			stepsOf(range).flatMap((key) => {
				const column = columns.find((each) => each.row.key === key);
				const ids = range.rowIds.filter((id) =>
					reverts(
						Number(id),
						column?.cells,
						column?.saved,
						column?.replacement,
					),
				);
				return ids.length === 0 ? [] : [[key, ids]];
			}),
		);
	const bad = useMemo((): (BadCell & { component: string; key: string })[] => {
		if (!editable) return [];
		return columns.flatMap((column) =>
			Object.entries(column.cells ?? NO_CELLS)
				.filter(([, text]) => readValue(text) === undefined)
				.map(([index, text]) => ({
					index: Number(index),
					text,
					component: column.row.body.name,
					key: column.row.key,
				})),
		);
	}, [editable, columns]);
	const record = useDraftRecord(project, network, editable);
	const elsewhere = editable
		? Math.max(0, invalidCells(record) - bad.length)
		: 0;
	const [firstBad] = bad;

	const output = field.is_output;
	const gridColumns = useMemo(
		(): DataGridColumn<ValueRow>[] => [
			{
				colId: TIMESTEP,
				headerName: t`timestep`,
				valueGetter: ({ data }) =>
					data === undefined ? undefined : timestepLabel(data.label),
				cellClass: "text-foreground-secondary",
				pinned: "left",
				width: 150,
				sortable: false,
				filter: false,
			},
			...columns.map((column): DataGridColumn<ValueRow> => {
				const { row, colour, held } = column;
				const key = row.key;
				return {
					colId: columnOf(key),
					headerName: row.body.name,
					...(held && {
						headerStart: (
							<span
								aria-hidden="true"
								data-slot="series-key"
								style={{ background: colour }}
								className="size-2.25 shrink-0 rounded-xs"
							/>
						),
					}),
					...(!held &&
						editing !== undefined && {
							headerEnd: (
								<Button
									variant="outline"
									size="xs"
									aria-label={t`Add series for ${attribute} of ${row.body.name}`}
									// A component with no static value has nothing to start from.
									disabled={column.staticValue === undefined}
									onClick={() => editing.start(column)}
								>
									<PlusIcon />
									{t`Add series`}
								</Button>
							),
						}),
					valueGetter: ({ data }) => {
						const typed = data?.typed[key];
						return stateOf(typed) === "invalid" ? typed : data?.values[key];
					},
					valueFormatter: ({ value, data }) => {
						const typed = data?.typed[key];
						if (stateOf(typed) === "invalid") return typed ?? "";
						return typeof value === "number"
							? shownNumber(i18n, value)
							: typeof value === "string"
								? value
								: "";
					},
					cellRenderer: SeriesPageValueCell,
					cellClass: (data) => {
						const state = stateOf(data?.typed[key]);
						return state === "edited"
							? "bg-warning/15"
							: state === "invalid"
								? "bg-destructive/7 text-destructive"
								: !held
									? "text-foreground-faint"
									: output
										? "text-foreground-secondary"
										: undefined;
					},
					numeric: true,
					sortable: false,
					filter: false,
					flex: 1,
					minWidth: held || !editable ? 110 : 190,
					...(editable &&
						held && {
							editable: true,
							editor: SeriesPageValueEditor,
						}),
				};
			}),
		],
		[columns, editable, editing, output, attribute, t, i18n],
	);
	const rowClasses = useMemo(
		() => ({
			"bg-brand-soft!": (row: ValueRow) =>
				hovered !== null && row.index >= hovered.from && row.index < hovered.to,
		}),
		[hovered],
	);
	const menu =
		editing &&
		((own: DataGridOwnMenuItems, range: CellRange | undefined) => {
			const back = range === undefined ? {} : reverted(range);
			const count = Object.values(back).reduce(
				(sum, ids) => sum + ids.length,
				0,
			);
			const set: DataGridMenuItem = {
				label: t`Set selected cells…`,
				disabled: range === undefined || stepsOf(range).length === 0,
				onSelect: () =>
					range && setSetting({ range, frozen: editing.freeze(range) }),
			};
			return [
				[own.copy, own.paste, set, own.fillDown].filter(
					(item) => item !== undefined,
				),
				[
					...(own.clear === undefined
						? []
						: [
								{
									...own.clear,
									label: t`Clear to the static value`,
									disabled:
										own.clear.disabled ||
										range === undefined ||
										!stepsOf(range).some(
											(key) => fallbackOf(key) !== undefined,
										),
								},
							]),
					...(count === 0
						? []
						: [
								{
									label: plural(count, {
										one: "Revert # cell",
										other: "Revert # cells",
									}),
									onSelect: () => editing.revert(back),
								},
							]),
				],
			];
		});

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-2">
			{editing && firstBad !== undefined && (
				<SeriesProblems
					component={firstBad.component}
					cells={bad}
					labels={labels}
					elsewhere={elsewhere}
					onGoTo={() => {
						if (firstBad.index < start || firstBad.index >= end) onReveal();
						setGoTo({
							rowId: String(firstBad.index),
							colId: columnOf(firstBad.key),
						});
					}}
				/>
			)}
			<SeriesPageValuesContext value={editing}>
				<DataGrid<ValueRow>
					ref={ref}
					aria-label={t`Values`}
					look="sheet"
					compact={compact}
					columns={gridColumns}
					rows={rows}
					rowId={rowIdOf}
					rowClasses={rowClasses}
					focusCell={goTo}
					onFocusCellUsed={() => setGoTo(undefined)}
					{...(editing && {
						cellRange: true,
						// A column with no static value has nothing to clear to.
						onCellRangeClear: (range: CellRange) =>
							void editing.write(
								Object.fromEntries(
									stepsOf(range).flatMap((key) => {
										const fallback = fallbackOf(key);
										return fallback === undefined
											? []
											: [
													[
														key,
														Object.fromEntries(
															range.rowIds.map((id) => [id, String(fallback)]),
														),
													],
												];
									}),
								),
							),
						onCellRangeFillDown: (range: CellRange) => {
							const [top, ...below] = range.rowIds;
							if (top === undefined) return;
							// A blank top cell has nothing to fill down.
							void editing.write(
								Object.fromEntries(
									stepsOf(range).flatMap((key) => {
										const text = editing.textOf(key, top);
										return text === ""
											? []
											: [
													[
														key,
														Object.fromEntries(below.map((id) => [id, text])),
													],
												];
									}),
								),
							);
						},
						onPaste: (pasted: PastedCell[], dropped: number) => {
							const typed: Typed = Object.create(null);
							const taken: PastedCell[] = [];
							let onStatic = 0;
							for (const cell of pasted) {
								const key = keyOf(cell.colId);
								if (key === undefined) continue;
								if (!editing.writable(key)) {
									onStatic += 1;
									continue;
								}
								taken.push(cell);
								const into = typed[key] ?? Object.create(null);
								typed[key] = into;
								into[cell.rowId] = unguardFormula(cell.text);
							}
							const { count, landed } = editing.write(typed);
							void landed.then((outcome) => {
								if (outcome !== "stored" || (dropped === 0 && onStatic === 0))
									return;
								const left = [
									...(dropped > 0
										? [
												plural(dropped, {
													one: "# pasted cell past the grid's edge left out.",
													other:
														"# pasted cells past the grid's edge left out.",
												}),
											]
										: []),
									...(onStatic > 0
										? [
												plural(onStatic, {
													one: "# pasted cell on a column with no series left out.",
													other:
														"# pasted cells on a column with no series left out.",
												}),
											]
										: []),
								].join(" ");
								// With nothing pasted, what it left out is the whole of it.
								toast.add(
									taken.length === 0
										? { title: left, type: "warning" }
										: {
												title: plural(taken.length, {
													one: "Pasted into # cell",
													other: "Pasted into # cells",
												}),
												description: left,
												type: "warning",
											},
								);
							});
							return {
								cells: taken.map(({ rowId, colId }) => ({ rowId, colId })),
								// Selected as written once the draft takes the cells.
								wrote:
									count === 0
										? false
										: landed.then((outcome) => outcome === "stored"),
							};
						},
						menu,
					})}
				/>
			</SeriesPageValuesContext>
			{editing && (
				<SetCellsDialog
					cells={
						setting === undefined
							? undefined
							: setting.range.rowIds.length * setting.frozen.keys.length
					}
					onClose={() => setSetting(undefined)}
					onSet={(text) => {
						if (setting !== undefined)
							editing.set(setting.range, text, setting.frozen);
					}}
				/>
			)}
		</div>
	);
}

function SeriesPageValueCell({
	data,
	colDef,
	valueFormatted,
}: DataGridCellProps<ValueRow>) {
	const { t } = useLingui();
	if (data === undefined) return null;
	const state = stateOf(data.typed[keyOf(colDef?.colId ?? "") ?? ""]);
	return (
		<>
			{state === "invalid" && (
				<span
					aria-hidden
					className="pointer-events-none absolute inset-y-0 start-0 w-0.5 bg-destructive"
				/>
			)}
			{valueFormatted}
			{state !== "held" && (
				<span className="sr-only">
					{state === "invalid" ? t`Not a number` : t`Edited in your draft`}
				</span>
			)}
		</>
	);
}

/** Takes any text: one that is not a number is kept, shown red, and keeps Save off. */
export function SeriesPageValueEditor({
	row,
	colId,
	close,
	cell,
	range,
	typed,
}: DataGridEditorProps<ValueRow>) {
	const { t } = useLingui();
	const editing = use(SeriesPageValuesContext);
	const key = keyOf(colId) ?? colId;
	// The creates and range as the editor opened, which a commit is bound to however long
	// it waits.
	// Its text as it opened, too: the editor commits pending text when that changes.
	const [opened] = useState(() => ({
		initial: editing?.textOf(key, row.id) ?? "",
		creates: editing?.createsOf([key]),
		frozen: range && editing?.freeze(range),
	}));
	if (editing === undefined) return null;
	const { attribute, write, set, retry, nameOf } = editing;
	const { frozen } = opened;
	const component = nameOf(key);
	const label = row.label;
	return (
		<TextCellEditor
			label={t`${attribute} of ${component} at ${label}`}
			initial={opened.initial}
			typed={typed}
			numeric
			cell={cell}
			check={(text) => ({ value: text })}
			onCommit={(text) => {
				write({ [key]: { [row.id]: text } }, opened.creates);
				return undefined;
			}}
			onCommitRange={
				range === undefined || frozen === undefined
					? undefined
					: (text) => set(range, text, frozen)
			}
			onKeep={retry}
			close={(move) => close(move)}
		/>
	);
}
