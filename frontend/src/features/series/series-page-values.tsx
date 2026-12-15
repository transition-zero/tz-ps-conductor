import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	createContext,
	type Ref,
	use,
	useId,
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
import { TextCellEditor } from "@/features/components/text-cell-editor";
import { type DraftRow, overlayRows } from "@/features/drafts/draft";
import { componentPart, type DraftRecord } from "@/features/drafts/record";
import {
	type AxisFingerprint,
	axisFingerprint,
	readValue,
	type SeriesAddress,
	type SeriesCells,
	type SeriesDraft,
	seriesAt,
	fallbackOf as staticOf,
} from "@/features/drafts/series-draft";
import {
	type CreateBinding,
	NO_ID,
	type SeriesRefusal,
	updateSeries,
	updateSeriesAt,
	type WriteOutcome,
} from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { invalidCells } from "@/features/drafts/utils";
import { timestepLabel } from "@/features/networks/time-axis/timesteps";
import { trackGrid } from "@/features/product-tips/grid-usage";
import {
	cellText,
	reverts,
	type Unless,
	withRevert,
	withValues,
	withWrite,
} from "@/features/series/cell-edits";
import {
	byTimestep,
	exactFit,
	readAxis,
	readSeriesTable,
	type TimeAxis,
	tableHeaders,
} from "@/features/series/fit";
import { splitHeading } from "@/features/series/import-sheet";
import { isTimedPaste } from "@/features/series/pasted-file";
import {
	type BadCell,
	SeriesProblems,
} from "@/features/series/series-problems";
import { useSeriesEditTracking } from "@/features/series/use-series-edit-tracking";
import type { TypedVia } from "@/features/series/use-series-writes";
import { i18n } from "@/i18n";
import { type CsvTable, parseCsv } from "@/lib/csv";
import { shownNumber } from "@/lib/format-number";
import { unguardFormula } from "@/lib/formula-guard";
import { own } from "@/lib/own";
import { toast } from "@/ui/toast";

/** One component's column: what it shows, its draft's typed cells and its static value. */
export interface SeriesPageColumn {
	row: DraftRow;
	colour: string;
	held: boolean;
	shown: readonly (ExtendedFloat | undefined)[];
	cells: SeriesCells | undefined;
	fallback: ExtendedFloat | undefined;
	// The component's static value, which a first write's series starts from, a
	// removal's included.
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
	edited: Record<string, boolean>;
}

// Text written into the draft, by component then timestep index.
type Typed = Record<string, Record<string, string>>;

// The create each component was edited on: an edit that waits, such as an open dialog,
// holds them from its opening.
type Creates = Readonly<Record<string, CreateBinding>>;

// The components a write takes, as it opened: those holding a series then, and those
// with a static value to start one from. It writes all of them or, once any one's
// series that stood no longer stands, none.
interface Frozen {
	keys: readonly string[];
	creates: Creates;
	versionHolds: Readonly<Record<string, boolean>>;
	// The row of each that held no series as it opened and had a static value: a series
	// starts from that row's static value in the draft the write lands on.
	starts: Readonly<Record<string, Pick<SeriesPageColumn, "row">>>;
	// The version and axis it opened on: a write once the page shows another refuses.
	version: string;
	axis: AxisFingerprint;
}

export interface ShownPage {
	version: string | undefined;
	axis: AxisFingerprint;
	editable: boolean;
}

// Read at the moment of a write, not when the grid rendered.
const now = (shown: { current: ShownPage }) => shown.current;

const sameAxis = (a: AxisFingerprint, b: AxisFingerprint) =>
	a.count === b.count &&
	a.first === b.first &&
	a.last === b.last &&
	a.digest === b.digest;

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
type SeriesPageOutcome = WriteOutcome | SeriesRefusal;

// Keyed by component (`key`), not by the grid's column id.
interface Editing {
	attribute: string;
	nameOf: (key: string) => string;
	writable: (key: string) => boolean;
	// Holds no series yet, and takes one from its static value on its first write.
	startable: (key: string) => boolean;
	createsOf: (keys: readonly string[]) => Creates;
	freeze: (keys: readonly string[]) => Frozen;
	// Answers how many cells it writes, and how the draft took them once it settles.
	write: (
		typed: Readonly<Typed>,
		frozen?: Frozen,
		via?: TypedVia,
	) => { count: number; landed: Promise<SeriesPageOutcome> };
	set: (range: CellRange, text: string, frozen: Frozen) => void;
	revert: (ids: Readonly<Record<string, readonly string[]>>) => void;
	retry: () => void;
	textOf: (key: string, id: string) => string;
}

const SeriesPageValuesContext = createContext<Editing | undefined>(undefined);

// The bucket's first timestep and the one after its last, and its last as shown.
const SeriesPageHoveredContext = createContext<{
	from: number;
	to: number;
	last: string;
} | null>(null);

const TIMESTEP = "timestep";

// A first row naming a time column marks a timed table, though a mistyped first time
// would hide it from the axis.
const TIME_HEADING =
	/^(time ?steps?|timestamps?|times?|date ?times?|dates?|snapshots?)$/i;
// A heading names the time column where it, or one of its words, is a time heading, as
// a heading joined from two header rows (`name snapshot`) is.
// The grid's own Copy heads the times with the translated word, which is taken too.
const isTimeHeading = (heading: string) =>
	TIME_HEADING.test(heading.trim()) ||
	heading.trim().toLowerCase() === t(i18n)`timestep`.toLowerCase() ||
	heading
		.trim()
		.split(/\s+/)
		.some((word) => TIME_HEADING.test(word));
// The one column a table's headings name as its times, if exactly one does; else the
// one blank heading, as a frame's unnamed index or a sheet's empty A1 leaves it.
const timeHeadingOf = (table: CsvTable, axis?: TimeAxis) => {
	const headings = tableHeaders(table, axis) ?? [];
	const named = headings.flatMap((heading, index) =>
		isTimeHeading(heading) ? [index] : [],
	);
	if (named.length > 0) return named.length === 1 ? named[0] : undefined;
	const blank = headings.flatMap((heading, index) =>
		heading.trim() === "" ? [index] : [],
	);
	return blank.length === 1 ? blank[0] : undefined;
};
// A first row naming a time column, read before the stricter header test: a component
// heading that reads as a number (`123`) must not turn a timed table into cell edits.
// The first line is read on its own too, so a sheet the CSV reader refuses (an unclosed
// quote below it) still goes whole to Import a sheet, which says what is wrong with it.
const headedByTime = (text: string) => {
	const [first = ""] = text.split(/\r?\n/, 1);
	const head = parseCsv(first);
	const cells =
		"rows" in head
			? (head.rows[0]?.cells ?? [])
			: first.split(first.includes("\t") ? "\t" : ",");
	if (cells.length > 1 && cells.some(isTimeHeading)) return true;
	const table = readSeriesTable(text);
	return (
		"rows" in table &&
		table.columns > 1 &&
		(table.rows[0]?.cells ?? []).some(isTimeHeading)
	);
};

// A component's column id, apart from the timestep column's whatever its name.
const columnOf = (key: string) => `c:${key}`;
const keyOf = (colId: string) =>
	colId.startsWith("c:") ? colId.slice(2) : undefined;
const keysIn = (range: CellRange) =>
	range.colIds.flatMap((colId) => keyOf(colId) ?? []);

const NO_CELLS: SeriesCells = {};

// `edited` is whether the draft's value differs from the saved one, as Revert sees it.
const stateOf = (typed: string | undefined, edited = false) =>
	typed === undefined
		? edited
			? "edited"
			: "held"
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
	// Opens Set selected cells over `cells` cells; `set` writes them.
	onSetCells: (cells: number, set: (text: string) => void) => void;
	// What the page shows now, which an edit that waits, such as an open editor, is
	// checked against when it commits. The page's, not this grid's: a change of version
	// can take the grid away, and its editor commits as it goes.
	shown: { current: ShownPage };
	// Every component name of the type, the draft's included: a pasted heading that
	// could name two of them is left to Import a sheet.
	names: ReadonlySet<string>;
	// Set to what takes a pasted table as cell edits, answering whether it did, while
	// the grid takes edits.
	pastes?: { current: ((text: string) => boolean) | undefined };
	// Takes a table with a time column pasted on a grid cell.
	onTimedPaste?: (text: string) => void;
	onCellRangeChange?: (range: CellRange | undefined) => void;
	ref?: Ref<DataGridHandle>;
}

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
	onSetCells,
	shown,
	names,
	pastes,
	onTimedPaste,
	onCellRangeChange,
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
				const edited: Record<string, boolean> = Object.create(null);
				for (const column of columns) {
					values[column.row.key] = column.shown[index];
					typed[column.row.key] = column.cells?.[id];
					edited[column.row.key] = reverts(
						index,
						column.cells,
						column.saved,
						column.replacement,
					);
				}
				return { id, index, label, values, typed, edited };
			}),
		[labels, start, end, columns],
	);
	// Read through a ref, so a write does not rebuild the columns and close an editor.
	const current = useRef(columns);
	useLayoutEffect(() => {
		current.current = columns;
	});
	const [goTo, setGoTo] = useState<{ rowId: string; colId: string }>();

	const tracked = useSeriesEditTracking();
	const editing = useMemo((): Editing | undefined => {
		if (!editable) return undefined;
		const byKey = (key: string) =>
			current.current.find((column) => column.row.key === key);
		const startable = (key: string) => {
			const column = byKey(key);
			return column?.held === false && column.staticValue !== undefined;
		};
		const writable = (key: string) =>
			byKey(key)?.held === true || startable(key);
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
					return [key, row?.status === "created" ? (row.id ?? NO_ID) : null];
				}),
			);
		// The component's static value in `record`, its draft edits included.
		const staticIn = (
			record: DraftRecord | undefined,
			{ row }: Pick<SeriesPageColumn, "row">,
		): ExtendedFloat | undefined => {
			const draft = componentPart(record);
			const body =
				draft === undefined
					? (row.saved ?? row.body)
					: overlayRows(
							draft,
							type,
							String(row.body.component_type ?? ""),
							row.saved === undefined ? [] : [row.saved],
						).find((each) =>
							row.id === undefined ? each.key === row.key : each.id === row.id,
						)?.body;
			return body === undefined ? undefined : staticOf(field, body[attribute]);
		};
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
								: outcome === "static"
									? t`Another tab cleared the static value this change started from, so it was not made.`
									: undefined;
			if (title !== undefined) toast.add({ title, type: "warning" });
		};
		// One draft change over every column it touches, each bound to its own component,
		// so one Undo takes it back.
		const change = (
			keys: readonly string[],
			edit: (
				draft: SeriesDraft,
				at: SeriesAddress,
				key: string,
				record: DraftRecord | undefined,
			) => SeriesDraft,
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
				refuse?: (
					draft: SeriesDraft,
					ats: readonly SeriesAddress[],
					record: DraftRecord | undefined,
				) => boolean | SeriesRefusal;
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
						(draft, ats, record) =>
							ats.reduce(
								(each, at, index) =>
									edit(each, at, keys[index] ?? at.component, record),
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
		const freeze = (keys: readonly string[]): Frozen => {
			const held = keys.filter(writable);
			return {
				keys: held,
				creates: createsOf(held),
				versionHolds: Object.fromEntries(
					held.map((key) => [key, byKey(key)?.versionHolds === true]),
				),
				starts: Object.fromEntries(
					held.flatMap((key) => {
						const column = byKey(key);
						return startable(key) && column !== undefined
							? [[key, { row: column.row }]]
							: [];
					}),
				),
				version,
				axis,
			};
		};
		const write = (
			typed: Readonly<Typed>,
			frozen = freeze(Object.keys(typed)),
			via: TypedVia = "cell",
		) => {
			let settle: (outcome: SeriesPageOutcome) => void = () => {};
			const landed = new Promise<SeriesPageOutcome>((resolve) => {
				settle = resolve;
			});
			const moved =
				frozen.version !== now(shown).version || !now(shown).editable
					? "version"
					: !sameAxis(frozen.axis, now(shown).axis)
						? "axis"
						: undefined;
			if (moved !== undefined) {
				notify(moved);
				settle(moved);
				return { count: 0, landed };
			}
			const changed: Typed = Object.create(null);
			// A cell left as it showed, with its saved value where the version holds one.
			const unless: Record<
				string,
				Record<string, { text: string; saved: ExtendedFloat | undefined }>
			> = Object.create(null);
			const columnsAt: Record<string, SeriesPageColumn> = Object.create(null);
			let count = 0;
			for (const key of frozen.keys) {
				const cells = typed[key] ?? {};
				// A column gone since the write opened is still written, under its create.
				const column = byKey(key);
				for (const [id, text] of Object.entries(cells)) {
					const next = cellText(text);
					count += 1;
					if (
						column !== undefined &&
						!Object.hasOwn(frozen.starts, key) &&
						textOf(key, id) === next
					) {
						columnsAt[key] = column;
						const into = unless[key] ?? Object.create(null);
						unless[key] = into;
						into[id] = { text: next, saved: column.saved?.[Number(id)] };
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
				(draft, at, key, record) => {
					// Under a step the draft leaves: its saved value, or the static value as
					// the draft the write lands on has it.
					const column = columnsAt[key];
					const fallback =
						column === undefined || seriesAt(draft.removed, at) !== undefined
							? undefined
							: staticIn(record, column);
					const under = Object.fromEntries(
						Object.entries(unless[key] ?? {}).map(
							([id, { text, saved }]): [string, Unless] => {
								const value = saved ?? fallback;
								return [
									id,
									{ text, under: value === undefined ? "" : String(value) },
								];
							},
						),
					);
					const from = own(frozen.starts, key);
					const start = from && staticIn(record, from);
					const begun =
						start === undefined ||
						stands(draft, at, frozen.versionHolds[key] === true)
							? draft
							: withValues(
									draft,
									at,
									new Float64Array(labels.length).fill(Number(start)),
									axis,
								);
					return withWrite(begun, at, changed[key] ?? {}, under, axis);
				},
				{
					creates: frozen.creates,
					conditional: Object.keys(unless).length > 0,
					refuse: (
						draft: SeriesDraft,
						ats: readonly SeriesAddress[],
						record: DraftRecord | undefined,
					) => {
						const refusals = ats.map((at, index) => {
							const key = keys[index] ?? "";
							if (stands(draft, at, frozen.versionHolds[key] === true))
								return undefined;
							const from = own(frozen.starts, key);
							if (!from) return "series";
							return staticIn(record, from) === undefined
								? "static"
								: undefined;
						});
						return refusals.includes("series")
							? "series"
							: refusals.includes("static")
								? "static"
								: false;
					},
					settle,
				},
			);
			void landed.then((outcome) => {
				if (outcome === "stored")
					tracked({ via, component_type: type, attribute, cells: count });
			});
			return { count, landed };
		};
		return {
			attribute,
			nameOf: (key) => byKey(key)?.row.body.name ?? key,
			writable,
			startable,
			createsOf,
			freeze,
			write,
			set: (range, text, frozen) =>
				void write(
					Object.fromEntries(
						frozen.keys.map((key) => [
							key,
							Object.fromEntries(range.rowIds.map((id) => [id, text])),
						]),
					),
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
		};
	}, [
		editable,
		type,
		field,
		attribute,
		project,
		network,
		version,
		labels,
		t,
		shown,
		tracked,
	]);

	// The selected components a range write takes: those holding a series, or a static
	// value to start one from.
	const stepsOf = (range: CellRange) =>
		editing === undefined
			? []
			: range.colIds
					.flatMap((colId) => keyOf(colId) ?? [])
					.filter(editing.writable);
	// Those that already hold one: Clear and Fill down would give a static column a
	// series of its own static value.
	const heldIn = (range: CellRange) =>
		stepsOf(range).filter((key) => editing?.startable(key) === false);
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
				cellRenderer: SeriesPageTimestepCell,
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
						const state = stateOf(data?.typed[key], data?.edited[key]);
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
					minWidth: 110,
					...(editable &&
						(held || column.staticValue !== undefined) && {
							editable: true,
							editor: SeriesPageValueEditor,
						}),
				};
			}),
		],
		[columns, editable, output, t, i18n],
	);
	const bucket = useMemo(
		() =>
			hovered && {
				...hovered,
				last: timestepLabel(labels[hovered.to - 1] ?? ""),
			},
		[hovered, labels],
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
				onSelect: () => {
					if (range === undefined) return;
					const frozen = editing.freeze(keysIn(range));
					onSetCells(range.rowIds.length * frozen.keys.length, (text) =>
						editing.set(range, text, frozen),
					);
				},
			};
			return [
				[
					own.copy,
					own.copyWithHeaders,
					own.paste,
					set,
					own.fillDown && {
						...own.fillDown,
						disabled:
							own.fillDown.disabled ||
							range === undefined ||
							heldIn(range).length === 0,
					},
				].filter((item) => item !== undefined),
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
										!heldIn(range).some((key) => fallbackOf(key) !== undefined),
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

	// A pasted table with a time column that fits the axis exactly, every column naming
	// a different component on the page that holds a series, lands as cell edits.
	const axis = useMemo(() => readAxis(labels), [labels]);
	const numbered =
		axis.kind === "labels" &&
		axis.labels.every(
			(label) => label.trim() !== "" && Number.isFinite(Number(label)),
		);
	const pasteIntoDraft = (into: Editing, text: string): boolean => {
		const table = readSeriesTable(text, axis);
		const exact = "rows" in table ? exactFit(table, axis) : undefined;
		if (exact === undefined || !("rows" in table)) return false;
		// Rows joined as the headings under a first row that already heads the times are
		// a heading and a bad data row; the sheet's own dialog shows how it read them.
		const raw = parseCsv(text);
		if ("rows" in raw) {
			const rows = raw.rows.slice(
				Math.max(
					raw.rows.findIndex((row) => row.cells.some((cell) => cell.trim())),
					0,
				),
			);
			const [first, second] = rows;
			if (
				rows.length !== table.rows.length &&
				isTimeHeading(first?.cells[exact.time] ?? "") &&
				(second?.cells[exact.time] ?? "").trim() !== ""
			)
				return false;
		}
		// On a numbered axis another column of numbers can pass for the times, so there
		// the times must be the one column headed as them; elsewhere they are read by
		// their content.
		if (
			numbered &&
			byTimestep(table, axis.labels) === undefined &&
			exact.time !== timeHeadingOf(table, axis)
		)
			return false;
		const byName = new Map(
			columns.map((column) => [column.row.body.name, column]),
		);
		// A component may be named `gas [MW]` beside `gas`.
		const sourceOf = (header: string | undefined) => {
			if (header === undefined) return undefined;
			const unitless = splitHeading(header).name;
			if (names.has(header) && names.has(unitless) && header !== unitless)
				return undefined;
			return byName.get(names.has(header) ? header : unitless);
		};
		const named = exact.columns.map((column) => ({
			source: sourceOf(column.header),
			values: column.values,
		}));
		if (
			named.some(({ source }) => source === undefined || !source.held) ||
			new Set(named.map(({ source }) => source?.row.key)).size !== named.length
		)
			return false;
		// Only the cells the paste changes in this tab's view are written, so another
		// tab's edit to a cell this one shows as pasted stays.
		const typed: Typed = Object.create(null);
		let changed = 0;
		for (const { source, values } of named) {
			if (source === undefined) continue;
			const cells: Record<string, string> = Object.create(null);
			values.forEach((value, index) => {
				const text = String(value);
				// As the write tells a change: by the text, so 0.1 over a typed 0.10 is one.
				if (into.textOf(source.row.key, String(index)) === cellText(text))
					return;
				cells[String(index)] = text;
				changed += 1;
			});
			if (Object.keys(cells).length > 0) typed[source.row.key] = cells;
		}
		const told = () =>
			toast.add({
				title:
					changed === 0
						? t`The pasted values match the series.`
						: plural(changed, {
								one: "Pasted # changed value into the draft.",
								other: "Pasted # changed values into the draft.",
							}),
			});
		if (changed === 0) told();
		else
			void into.write(typed, undefined, "paste").landed.then((outcome) => {
				if (outcome === "stored") told();
			});
		return true;
	};
	useLayoutEffect(() => {
		if (pastes === undefined || editing === undefined) return;
		pastes.current = (text) => pasteIntoDraft(editing, text);
		return () => {
			pastes.current = undefined;
		};
	});

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-2">
			{editing && (firstBad !== undefined || elsewhere > 0) && (
				<SeriesProblems
					component={firstBad?.component ?? ""}
					cells={bad}
					labels={labels}
					elsewhere={elsewhere}
					onGoTo={() => {
						if (firstBad === undefined) return;
						if (firstBad.index < start || firstBad.index >= end) onReveal();
						setGoTo({
							rowId: String(firstBad.index),
							colId: columnOf(firstBad.key),
						});
					}}
				/>
			)}
			<SeriesPageValuesContext value={editing}>
				<SeriesPageHoveredContext value={bucket}>
					<DataGrid<ValueRow>
						onUsage={trackGrid("series")}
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
						cellRange
						onCellRangeChange={onCellRangeChange}
						{...(editing && {
							...(onTimedPaste && {
								takePaste: (text: string) => {
									if (!isTimedPaste(text, axis) && !headedByTime(text))
										return false;
									onTimedPaste(text);
									return true;
								},
							}),
							// A column with no static value has nothing to clear to.
							onCellRangeClear: (range: CellRange) =>
								void editing.write(
									Object.fromEntries(
										heldIn(range).flatMap((key) => {
											const fallback = fallbackOf(key);
											return fallback === undefined
												? []
												: [
														[
															key,
															Object.fromEntries(
																range.rowIds.map((id) => [
																	id,
																	String(fallback),
																]),
															),
														],
													];
										}),
									),
								),
							onCellRangeFillDown: (range: CellRange) => {
								const [top, ...below] = range.rowIds;
								if (top === undefined) return;
								// A blank top cell has nothing to fill down, unless the draft typed it so.
								void editing.write(
									Object.fromEntries(
										heldIn(range).flatMap((key) => {
											const text = editing.textOf(key, top);
											return text === "" &&
												columns.find((column) => column.row.key === key)
													?.cells?.[top] === undefined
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
								const { count, landed } = editing.write(
									typed,
									undefined,
									"paste",
								);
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
														one: "# pasted cell on a column with no static value left out.",
														other:
															"# pasted cells on a column with no static value left out.",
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
				</SeriesPageHoveredContext>
			</SeriesPageValuesContext>
		</div>
	);
}

function SeriesPageTimestepCell({
	data,
	value,
	eGridCell,
}: DataGridCellProps<ValueRow, string>) {
	const { t } = useLingui();
	const bucket = use(SeriesPageHoveredContext);
	const described = useId();
	// One timestep is the current time; the rest of a wider bucket shows by its row.
	const current =
		data !== undefined && bucket !== null && data.index === bucket.from;
	const wide = current && bucket.to - bucket.from > 1;
	// On the gridcell, as AG Grid focuses it rather than this renderer's content, and
	// taken off it again as AG Grid reuses the cell for another row.
	useLayoutEffect(() => {
		if (!current) return;
		eGridCell.setAttribute("aria-current", "time");
		if (wide) eGridCell.setAttribute("aria-describedby", described);
		return () => {
			eGridCell.removeAttribute("aria-current");
			eGridCell.removeAttribute("aria-describedby");
		};
	}, [eGridCell, current, wide, described]);
	if (data === undefined) return null;
	if (!wide || bucket === null) return <span>{value}</span>;
	const last = bucket.last;
	return (
		<>
			<span>{value}</span>
			<span id={described} hidden>
				{t`The chart readout covers ${value} to ${last}`}
			</span>
		</>
	);
}

function SeriesPageValueCell({
	data,
	colDef,
	valueFormatted,
	eGridCell,
}: DataGridCellProps<ValueRow>) {
	const { t } = useLingui();
	const editing = use(SeriesPageValuesContext);
	const described = useId();
	const key = keyOf(colDef?.colId ?? "") ?? "";
	const startable = data !== undefined && editing?.startable(key) === true;
	const name = startable ? editing.nameOf(key) : "";
	const hint = t`Type or paste to give ${name} a series.`;
	useLayoutEffect(() => {
		if (!startable) return;
		eGridCell.setAttribute("aria-describedby", described);
		eGridCell.title = hint;
		return () => {
			eGridCell.removeAttribute("aria-describedby");
			eGridCell.removeAttribute("title");
		};
	}, [eGridCell, startable, described, hint]);
	if (data === undefined) return null;
	const state = stateOf(data.typed[key], data.edited[key]);
	if (startable) {
		return (
			<>
				{valueFormatted}
				<span id={described} hidden>
					{hint}
				</span>
			</>
		);
	}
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
function SeriesPageValueEditor({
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
	// What the editor opened on, which a commit is bound to however long it waits; its
	// text too, as the editor commits pending text when that changes.
	const [opened] = useState(() => ({
		initial: editing?.textOf(key, row.id) ?? "",
		one: editing?.freeze([key]),
		frozen: range && editing?.freeze(keysIn(range)),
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
				write({ [key]: { [row.id]: text } }, opened.one);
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
