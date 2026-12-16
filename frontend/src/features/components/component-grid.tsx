import type { I18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type ComponentProps,
	createContext,
	type ReactNode,
	type Ref,
	type RefObject,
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
	type DataGridColumnGroup,
	type DataGridHandle,
	type DataGridMenuItem,
	type DataGridProps,
	OUTPUT_CELL_CLASS,
} from "@/components/data-grid";
import { BoolEditor } from "@/features/components/bool-editor";
import {
	ColumnChecklist,
	ColumnChecklistContext,
	type ColumnChecklistSource,
} from "@/features/components/column-checklist";
import { GREY_BAND, GROUP_BANDS } from "@/features/components/constants";
import { DraftMark } from "@/features/components/draft-mark";
import { FieldEditor } from "@/features/components/field-editor";
import { NameEditor } from "@/features/components/name-editor";
import {
	heldCell,
	isMissing,
	isNumeric,
	seriesShownOn,
	withOutputValues,
} from "@/features/components/shown-cell";
import {
	type EditGrid,
	trackingCells,
} from "@/features/components/track-edits";
import { useComponentGridUsage } from "@/features/components/use-component-grid-usage";
import {
	type EditScope,
	EditScopeContext,
} from "@/features/components/use-edit-scope";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { LiveRowsContext } from "@/features/components/use-live-row";
import {
	SetCellsContext,
	type TypeNoun,
	useRangeWrites,
} from "@/features/components/use-range-writes";
import {
	canStartSeries,
	columnWidth,
	deletedMessage,
	headerWidth,
	isSet,
	isTrueFalse,
	type OutputValues,
	requiredMessage,
	seriesLabel,
	seriesStepsLabel,
	stepsOf,
	type TypeSeries,
	tickId,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	breaksInCell,
	isExpressionField,
	isMultilineField,
} from "@/features/constraints/constraint-fields";
import type { ExpressionMarks } from "@/features/constraints/use-constraint-marks";
import type { DraftRow } from "@/features/drafts/draft";
import {
	type BatchRefusal,
	shownOrEmpty,
	shownValue,
} from "@/features/drafts/utils";
import { EXPRESSION_LANGUAGE_URL } from "@/features/expressions/constants";
import { ExpressionText } from "@/features/expressions/expression-text";
import { FieldHelp } from "@/features/forms/field-help";
import { hasFieldHelp } from "@/features/forms/utils";
import { cssColour } from "@/features/networks/utils";
import {
	SeriesHoverCard,
	type SeriesHoverCardContext,
} from "@/features/series/series-hover-card";
import type { seriesPageLink } from "@/features/shell/tab-links";
import { unboundedAsNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import { Badge } from "@/ui/badge";
import { Checkbox } from "@/ui/checkbox";
import {
	ChartLineIcon,
	CircleAlertIcon,
	PlusIcon,
	TriangleAlertIcon,
	Undo2Icon,
} from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export interface ComponentGridProps
	extends Pick<
		DataGridProps<DraftRow>,
		| "selectOnArrival"
		| "scrollTo"
		| "onScrolledTo"
		| "compact"
		| "rowClasses"
		| "foot"
		| "shrinkToRows"
		| "clearOf"
		| "onQuickFiltered"
		| "onFocusCellHidden"
		| "noMatch"
	> {
	label: string;
	// The url token of the type shown.
	type: string;
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	rows: DraftRow[];
	series: TypeSeries;
	// The series of `series` that only the draft holds, drawn as draft edits.
	draftSeries?: TypeSeries;
	// The time axis shown; a series removal made over a draft on another one is refused,
	// as is one made while the axis could not be read.
	timesteps?: readonly string[];
	timestepsFailed?: boolean;
	outputs?: OutputValues;
	quickFilter?: string;
	searchCleared?: RefObject<boolean>;
	rowFilter?: ((row: DraftRow) => boolean) | null;
	// The page's column filters, in place of the grid's own; `rowFilter` applies them.
	checklists?: ColumnChecklistSource;
	noRows: ReactNode;
	onShownChange?: (count: number, filtered: boolean) => void;
	// Absent where the grid edits nothing, as on an earlier version or in a reader.
	editing?: EditScope;
	// The grid its edits are counted under.
	editGrid?: EditGrid;
	refusals?: readonly BatchRefusal[];
	// The ids of the ticked rows (`tickId`); without `onTickedChange` it has no checkboxes.
	ticked?: readonly string[];
	onTickedChange?: (keys: string[]) => void;
	// The ids of the ticked rows the grid shows, which the menu's Delete counts.
	shownTicked?: readonly string[];
	onShownTickedChange?: (keys: string[]) => void;
	// Names a type in the range menu's messages; a grid that edits nothing has none.
	noun?: TypeNoun;
	// The range menu's Edit… and Duplicate…, and a deleted row's Restore row, on a range
	// of one row.
	onEditRow?: (row: DraftRow) => void;
	onDuplicateRow?: (row: DraftRow) => void;
	onDeleteRows?: (rows: DraftRow[]) => void;
	onRestoreRow?: (row: DraftRow) => void;
	// The range menu's first items on a range of one row, on any version.
	rowMenuItems?: (row: DraftRow) => DataGridMenuItem[];
	// The name a live row's required reference holds when the draft deletes it.
	deletedReference?: DeletedReference;
	focusCell?: { rowId: string; colId: string };
	onFocusCellUsed?: () => void;
	// The Identity group's columns, in place of the locked name.
	identity?: DataGridColumn<DraftRow>[];
	// Columns that follow a field's column in its group, by the field's name, and show
	// while it does.
	beside?: Readonly<Record<string, DataGridColumn<DraftRow>[]>>;
	// The `beside` columns as read-only outputs, which a write over a range skips.
	besideFields?: readonly FieldDescription[];
	nameNote?: (row: DraftRow) => ReactNode;
	onOpenSeries?: (row: DraftRow, field: FieldDescription) => void;
	// Enter or a double-click on an expression or multi-line text the cell does not edit.
	onOpenInForm?: (row: DraftRow, field: string) => void;
	// The server check's problems with a row's expression, drawn on its cell.
	expressionMarks?: ExpressionMarks;
	// Previews a series' chip on hover and focus.
	seriesCard?: SeriesHoverCardContext;
	// Offers "Add series" on an empty cell of a field that takes one.
	onAddSeries?: (row: DraftRow, field: FieldDescription) => void;
	// Whether a series cell's chip opens it; false keeps the chip as text.
	opensSeries?: (row: DraftRow, field: FieldDescription) => boolean;
	// The series open in the side panel, whose chip is drawn open.
	openedSeries?: { row: string; field: string };
	// Where a header's series badge leads: the attribute's series page.
	seriesLink?: (attribute: string) => ReturnType<typeof seriesPageLink>;
	ref?: Ref<DataGridHandle>;
}

const NO_REFUSALS: readonly BatchRefusal[] = [];
const NO_TICKS: readonly string[] = [];
const NO_NOUN: TypeNoun = { one: "", other: "" };

const isDeleted = (row: DraftRow) => row.status === "deleted";
const ROW_CLASSES = { "opacity-50": isDeleted };

const refusalAt = (
	refusals: readonly BatchRefusal[],
	row: string,
	field: string,
) =>
	refusals.find(
		(each) => each.entry.name === row && (each.field ?? "name") === field,
	);

// The server's text, as received, on the cell it refused. A refusal of no field is
// shown on the name.
function Refused({
	refusals,
	row,
	field,
	numeric = false,
	children,
}: {
	refusals: readonly BatchRefusal[];
	row: string;
	field: string;
	numeric?: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const refusal = refusalAt(refusals, row, field);
	if (refusal === undefined) return children;
	return (
		<span
			title={refusal.message}
			className={cn(
				"flex w-full min-w-0 items-center gap-1 text-destructive",
				numeric && "justify-end",
			)}
		>
			<span
				aria-hidden
				className="pointer-events-none absolute inset-y-0 start-0 w-0.5 bg-destructive"
			/>
			{children}
			<span className="sr-only">{t`Refused: ${refusal.message}`}</span>
		</span>
	);
}

type DeletedReference = (
	field: FieldDescription,
	row: DraftRow,
) => string | undefined;

// Read by each cell rather than by the columns, which the grid would otherwise build
// again on every draft change.
const DeletedReferenceContext = createContext<DeletedReference | undefined>(
	undefined,
);

// A live row whose required reference names a component the draft deletes, which Save
// waits on. It takes no title under a refusal, whose own title is the server's words.
function Gone({
	field,
	row,
	titled,
	children,
}: {
	field: FieldDescription;
	row: DraftRow;
	titled: boolean;
	children: ReactNode;
}) {
	const { i18n } = useLingui();
	const lookup = use(DeletedReferenceContext);
	const named = row.status === "deleted" ? undefined : lookup?.(field, row);
	if (named === undefined) return children;
	const message = deletedMessage(i18n, named);
	return (
		<span
			title={titled ? message : undefined}
			className="flex w-full min-w-0 items-center text-destructive"
		>
			<span
				aria-hidden
				className="pointer-events-none absolute inset-y-0 start-0 w-0.5 bg-destructive"
			/>
			{children}
			<span className="sr-only">{message}</span>
		</span>
	);
}

// A row the draft adds that leaves a required field empty, which Save waits on. It
// takes no title under a refusal, whose own title is the server's words.
function Missing({ message, titled }: { message: string; titled: boolean }) {
	return (
		<span
			title={titled ? message : undefined}
			className="flex w-full min-w-0 items-center text-destructive"
		>
			<span
				aria-hidden
				className="pointer-events-none absolute inset-y-0 start-0 w-0.5 bg-destructive"
			/>
			<span className="text-foreground-faint">—</span>
			<span className="sr-only">{message}</span>
		</span>
	);
}

const ExpressionMarksContext = createContext<ExpressionMarks | undefined>(
	undefined,
);

function ExpressionCell({ row, text }: { row: DraftRow; text: string }) {
	const { t } = useLingui();
	const problems = use(ExpressionMarksContext)?.(row);
	const error = problems?.some(({ severity }) => severity === "error");
	return (
		<Tooltip>
			<TooltipTrigger
				render={<span className="block min-w-0 truncate font-mono" />}
			>
				{problems !== undefined && (
					<span
						aria-hidden
						className={cn(
							"pointer-events-none absolute inset-y-0 start-0 w-0.5",
							error ? "bg-destructive" : "bg-warning",
						)}
					/>
				)}
				<ExpressionText text={text} />
				{problems?.map(({ severity, message, position }) => (
					<span key={`${severity}:${position}:${message}`} className="sr-only">
						{severity === "error"
							? t`Error: ${message}`
							: t`Warning: ${message}`}
					</span>
				))}
			</TooltipTrigger>
			<TooltipContent className="flex max-w-xl flex-col gap-1.5 font-mono break-all whitespace-pre-wrap">
				{text}
				{problems?.map(({ severity, message, position }) => {
					const Icon =
						severity === "error" ? CircleAlertIcon : TriangleAlertIcon;
					return (
						<span
							key={`${severity}:${position}:${message}`}
							className="flex items-start gap-1.5 font-sans"
						>
							<Icon
								aria-hidden
								className={cn(
									"mt-px size-3.5 shrink-0",
									severity === "error" ? "text-destructive" : "text-warning",
								)}
							/>
							{message}
						</span>
					);
				})}
			</TooltipContent>
		</Tooltip>
	);
}

// Read by each cell, as `DeletedReferenceContext` is, so a draft change reaches it.
const SeriesOpenedContext = createContext<
	{ row: string; field: string } | undefined
>(undefined);

const SeriesOpensContext = createContext<
	((row: DraftRow, field: FieldDescription) => boolean) | undefined
>(undefined);

const SeriesCardSource = createContext<SeriesHoverCardContext | undefined>(
	undefined,
);

const chipLook = (draft: boolean) =>
	cn(
		"inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md border px-2 text-xs",
		draft
			? "border-warning bg-warning/10 text-warning-text"
			: "border-border-strong bg-card text-foreground-secondary",
	);

export function SeriesChipFace({
	text,
	short,
	draft,
}: {
	text: string;
	short: string;
	draft: boolean;
}) {
	return (
		<span className={chipLook(draft)} title={text}>
			<ChartLineIcon className="size-3.5 shrink-0" />
			<span className="sr-only">{text}</span>
			<span aria-hidden className="truncate">
				{short}
			</span>
		</span>
	);
}

// Spreads the rest so the hover card's trigger can render it.
export function SeriesChipButton({
	label,
	short,
	draft,
	open,
	onOpen,
	onClick,
	...rest
}: {
	label: string;
	short: string;
	draft: boolean;
	open?: boolean;
	onOpen: () => void;
} & Omit<ComponentProps<"button">, "children">) {
	return (
		<button
			{...rest}
			type="button"
			aria-label={label}
			aria-expanded={open}
			onClick={(event) => {
				onClick?.(event);
				event.stopPropagation();
				onOpen();
			}}
			className={cn(
				chipLook(draft),
				"outline-none focus-visible:ring-2 focus-visible:ring-ring",
				draft ? "hover:bg-warning/20" : "hover:bg-accent hover:text-foreground",
				open && "bg-accent text-foreground",
			)}
		>
			<ChartLineIcon className="size-3.5 shrink-0" />
			<span className="truncate">{short}</span>
		</button>
	);
}

function SeriesChip({
	row,
	field,
	text,
	short,
	draft,
	onOpen,
	savedSteps,
}: {
	row: DraftRow;
	field: FieldDescription;
	text: string;
	short: string;
	draft: boolean;
	onOpen: () => void;
	savedSteps: number | undefined;
}) {
	const card = use(SeriesCardSource);
	const opens = use(SeriesOpensContext);
	const opened = use(SeriesOpenedContext);
	if (opens !== undefined && !opens(row, field))
		return <SeriesChipFace text={text} short={short} draft={draft} />;
	const open = opened?.row === row.key && opened.field === field.name;
	const chip = (
		<SeriesChipButton
			label={text}
			short={short}
			draft={draft}
			open={open}
			onOpen={onOpen}
		/>
	);
	return card === undefined ? (
		chip
	) : (
		<SeriesHoverCard
			context={card}
			field={field}
			row={row}
			savedSteps={savedSteps}
			onOpen={onOpen}
		>
			{chip}
		</SeriesHoverCard>
	);
}

const NO_OUTPUTS: OutputValues = {};

// Room for a name beside a note such as "Not applied"; at the usual 160 the note leaves
// the name a letter or two.
const NOTED_NAME_WIDTH = 270;

const sameKeys = (a: readonly string[], b: readonly string[]) =>
	a.length === b.length && a.every((key, at) => key === b[at]);

const NO_SERIES: TypeSeries = {};

type Words = {
	series: (steps: number) => string;
	steps: (steps: number) => string;
};

// What a cell shows: its series, its own value, the field's default, or nothing.
type Shown =
	// `short` is the chip's face; `text` names it and is what a copy takes.
	| { kind: "series"; text: string; short: string }
	| { kind: "value" | "default"; text: string; value: unknown }
	| { kind: "none" };

function shownOf(
	field: FieldDescription,
	row: ComponentBody,
	key: string,
	series: TypeSeries,
	i18n: I18n,
	words: Words,
): Shown {
	const held = heldCell(field, row, key, series);
	if (held.kind === "none") return held;
	if (held.kind === "series")
		return {
			kind: "series",
			text: words.series(held.steps),
			short: words.steps(held.steps),
		};
	const { kind, value } = held;
	return {
		kind,
		text: shownValue(i18n, isNumeric(field) ? unboundedAsNumber(value) : value),
		value,
	};
}

// What the import reads back as the component holds it: an unset field is empty, not
// its default, and a series or a curve is the label the import skips.
function exportValue(
	field: FieldDescription,
	row: ComponentBody,
	key: string,
	series: TypeSeries,
) {
	const steps = stepsOf(series, field.name, key);
	if (steps !== undefined)
		return `series · ${Number.isNaN(steps) ? "?" : steps}`;
	const value = row[field.name];
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return value;
	}
	if (typeof value === "object" && value !== null) {
		return `curve · ${Object.keys(value).length} points`;
	}
	return null;
}

// The series badge: 40px of icon, padding and border around a "1,234 series" label.
const besideName = (counted: number) =>
	counted > 0 ? 40 + `${counted.toLocaleString("en")} series`.length * 6.5 : 0;

function DraftedCell({
	row,
	field,
	label,
	numeric,
	saved,
	revertible = true,
	children,
}: {
	row: DraftRow;
	field: string;
	label: string;
	numeric: boolean;
	// None where the cell's own hover card shows it whole.
	saved: string | undefined;
	// Revert takes back component edits only.
	revertible?: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const editing = use(EditScopeContext);
	const component = row.key;
	return (
		<span
			title={saved}
			className={cn(
				"group/cell flex h-full w-full items-center gap-1",
				numeric && "justify-end",
			)}
		>
			<DraftMark label={t`Edited in your draft`} />
			{editing !== undefined &&
				revertible &&
				(field !== "name" || editing.rename !== undefined) &&
				editing.revertible(row, field) && (
					<button
						type="button"
						tabIndex={-1}
						aria-label={t`Revert ${label} of ${component}`}
						onClick={(event) => {
							event.stopPropagation();
							editing.revert(row, field);
						}}
						className={cn(
							"text-muted-foreground opacity-0 outline-none hover:text-foreground group-hover/cell:opacity-100",
							!numeric && "order-last",
						)}
					>
						<Undo2Icon className="size-3.5" />
					</button>
				)}
			{children}
		</span>
	);
}

function NameCell({
	data,
	refusals,
}: {
	data: DraftRow;
	refusals: readonly BatchRefusal[];
}) {
	const { t } = useLingui();
	const savedName = data.saved?.name ?? data.key;
	// The refusal's own title, outside, would lose to the name's.
	const nameTitle =
		refusalAt(refusals, data.key, "name") === undefined
			? data.body.name
			: undefined;
	if (data.status === "deleted")
		return (
			<Refused refusals={refusals} row={data.key} field="name">
				<span title={nameTitle} className="block truncate line-through">
					{data.saved === undefined && (
						<DraftMark label={t`Added in your draft`} />
					)}
					{data.body.name}
				</span>
			</Refused>
		);
	return data.changed.includes("name") ? (
		<DraftedCell
			row={data}
			field="name"
			label={t`Name`}
			numeric={false}
			saved={t`Draft · saved value ${savedName}`}
		>
			<Refused refusals={refusals} row={data.key} field="name">
				<span className="min-w-0 truncate">{data.body.name}</span>
			</Refused>
		</DraftedCell>
	) : (
		<Refused refusals={refusals} row={data.key} field="name">
			<span title={nameTitle} className="block truncate">
				{data.status === "created" && (
					<DraftMark label={t`Added in your draft`} />
				)}
				{data.body.name}
			</span>
		</Refused>
	);
}

// A cell holds a series, a curve, an output or text over several lines, none of which
// it edits, and a row the draft deletes edits nothing.
function editableIn(field: FieldDescription, series: TypeSeries, type: string) {
	return (row: DraftRow) => {
		const value = row.body[field.name];
		return (
			!field.is_output &&
			!breaksInCell(type, field.name, value) &&
			row.status !== "deleted" &&
			stepsOf(series, field.name, row.key) === undefined &&
			(typeof value !== "object" || value === null)
		);
	};
}

export function ComponentGrid({
	label,
	type,
	fields,
	visible,
	rows,
	series,
	draftSeries = NO_SERIES,
	timesteps,
	timestepsFailed = false,
	outputs = NO_OUTPUTS,
	quickFilter,
	searchCleared,
	rowFilter,
	checklists,
	noRows,
	onShownChange,
	editing,
	editGrid = "components",
	refusals = NO_REFUSALS,
	ticked = NO_TICKS,
	onTickedChange,
	shownTicked = NO_TICKS,
	onShownTickedChange,
	noun = NO_NOUN,
	onEditRow,
	onDuplicateRow,
	onDeleteRows,
	onRestoreRow,
	rowMenuItems,
	deletedReference,
	expressionMarks,
	focusCell,
	onFocusCellUsed,
	identity,
	beside,
	besideFields,
	nameNote,
	onOpenSeries,
	onOpenInForm,
	seriesCard,
	onAddSeries,
	opensSeries: chipOpens,
	openedSeries,
	seriesLink,
	rowClasses,
	ref,
	...grid
}: ComponentGridProps) {
	const { t, i18n } = useLingui();
	const labels = useGroupLabels();
	// An output reads the solve beside the row, and is never its field's default.
	const shownFields = useMemo(
		() =>
			fields.map((each) =>
				each.is_output ? { ...each, default: null } : each,
			),
		[fields],
	);
	const shownRows = useMemo(
		() => withOutputValues(rows, outputs),
		[rows, outputs],
	);
	const shownClasses = useMemo(
		() =>
			rowClasses === undefined
				? ROW_CLASSES
				: { ...rowClasses, ...ROW_CLASSES },
		[rowClasses],
	);
	const rangeFields = useMemo(
		() => (besideFields === undefined ? fields : [...fields, ...besideFields]),
		[fields, besideFields],
	);
	const usage = useComponentGridUsage({
		grid: type === CUSTOM_CONSTRAINTS ? "constraints" : editGrid,
		checklists,
		quickFilter,
		searchCleared,
		onShownChange,
	});
	const writes = useRangeWrites({
		editing,
		grid: editGrid,
		rows,
		fields: rangeFields,
		series,
		draftSeries,
		timesteps,
		timestepsFailed,
		ticked,
		shownTicked,
		noun,
		onEditRow,
		onDuplicateRow,
		onDeleteRows,
		onRestoreRow,
	});
	const liveRows = useMemo(
		() => new Map(rows.map((row) => [tickId(row), row])),
		[rows],
	);
	const onSelectionChange = useMemo(
		() =>
			onTickedChange === undefined
				? undefined
				: (chosen: DraftRow[]) => onTickedChange(chosen.map(tickId)),
		[onTickedChange],
	);
	// The same array while the keys are, so a row update that leaves them alone does not
	// have the grid apply them over a tick clicked since.
	const lastKeys = useRef<readonly string[]>(NO_TICKS);
	const tickedKeys = useMemo(() => {
		// The page follows a created row's tick to its saved name an effect later; applying
		// the keys before then unticks it.
		const ids = new Set(rows.map(tickId));
		if (ticked.some((id) => !ids.has(id))) return lastKeys.current;
		const wanted = new Set(ticked);
		const keys = rows.filter((row) => wanted.has(tickId(row))).map(tickId);
		if (!sameKeys(keys, lastKeys.current)) lastKeys.current = keys;
		return lastKeys.current;
	}, [rows, ticked]);
	// The grid reports on every filter keystroke, mostly with the same ticks.
	const lastShown = useRef<readonly string[]>(shownTicked);
	const onShownSelectionChange = useMemo(
		() =>
			onShownTickedChange === undefined
				? undefined
				: (shown: DraftRow[]) => {
						const keys = shown.map(tickId);
						if (sameKeys(keys, lastShown.current)) return;
						lastShown.current = keys;
						onShownTickedChange(keys);
					},
		[onShownTickedChange],
	);
	// The columns read only whether the grid edits, not the scope; a cell reads the
	// scope from context, and Space from `scope`. They are still
	// rebuilt whenever `fields` is a new array, as it is after every edit.
	const scope = useRef(editing);
	useLayoutEffect(() => {
		scope.current = editing;
	}, [editing]);
	// An editor open when the grid stops editing keeps the last scope, which writes
	// nothing, until the page closes it.
	const tracked = useMemo(
		() => editing && trackingCells(editing, editGrid),
		[editing, editGrid],
	);
	const [lastScope, setLastScope] = useState(tracked);
	if (tracked !== undefined && tracked !== lastScope) setLastScope(tracked);
	const inertScope = useMemo(
		() =>
			lastScope && {
				...lastScope,
				edit: () => {},
				revert: () => {},
				revertible: () => false,
				rename: undefined,
				deleteRows: undefined,
				restoreRow: undefined,
				retry: () => {},
			},
		[lastScope],
	);
	const editorScope = tracked ?? inertScope;
	// Stays true once the grid has edited, so an editor open when it stops keeps its
	// definition; a cell is editable only while `scope` holds a scope.
	const editable = editorScope !== undefined;
	const openSeries = useRef(onOpenSeries);
	useLayoutEffect(() => {
		openSeries.current = onOpenSeries;
	}, [onOpenSeries]);
	const addSeries = useRef(onAddSeries);
	useLayoutEffect(() => {
		addSeries.current = onAddSeries;
	}, [onAddSeries]);
	const openInForm = useRef(onOpenInForm);
	useLayoutEffect(() => {
		openInForm.current = onOpenInForm;
	}, [onOpenInForm]);
	const menuItems = useMemo(() => {
		const range = writes?.menuItems;
		if (range === undefined && rowMenuItems === undefined) return undefined;
		return (cells: CellRange) => {
			const [rowId] = cells.rowIds;
			const [colId] = cells.colIds;
			const row = rows.find((each) => tickId(each) === rowId);
			const own =
				rowMenuItems === undefined ||
				row === undefined ||
				cells.rowIds.length !== 1
					? []
					: rowMenuItems(row);
			const groups = [
				...(own.length === 0 ? [] : [own]),
				...(range?.(cells) ?? []),
			];
			const field = fields.find((each) => each.name === colId);
			if (
				onAddSeries === undefined ||
				cells.rowIds.length !== 1 ||
				cells.colIds.length !== 1 ||
				row === undefined ||
				field === undefined ||
				stepsOf(series, field.name, row.key) !== undefined ||
				!canStartSeries(field, row)
			)
				return groups;
			return [
				...groups,
				[
					{
						label: t`Add series`,
						onSelect: () => addSeries.current?.(row, field),
					},
				],
			];
		};
	}, [writes, rows, fields, series, onAddSeries, rowMenuItems, t]);
	const opensSeries = onOpenSeries !== undefined;
	const checks = checklists !== undefined;
	const addsSeries = onAddSeries !== undefined;
	const noted = useMemo(
		() => nameNote !== undefined && rows.some((row) => nameNote(row) != null),
		[rows, nameNote],
	);
	// Each field's series on a live row whose chip opens, as the header counts them.
	const countedNow = useMemo(() => {
		const counts = new Map<string, number>();
		for (const field of fields) {
			let count = 0;
			for (const row of rows) {
				if (
					row.status !== "deleted" &&
					stepsOf(seriesShownOn(series, field, row), field.name, row.key) !==
						undefined &&
					chipOpens?.(row, field) !== false
				)
					count += 1;
			}
			if (count > 0) counts.set(field.name, count);
		}
		return counts;
	}, [fields, rows, series, chipOpens]);
	// Kept while the counts are the same, so a new rows array does not rebuild the columns.
	const [seriesCounts, setSeriesCounts] = useState(countedNow);
	if (
		countedNow !== seriesCounts &&
		(countedNow.size !== seriesCounts.size ||
			[...countedNow].some(([name, count]) => seriesCounts.get(name) !== count))
	)
		setSeriesCounts(countedNow);
	const columns = useMemo(() => {
		const words: Words = {
			series: seriesLabel,
			steps: seriesStepsLabel,
		};
		const seriesOf = (field: FieldDescription, row: DraftRow) =>
			seriesShownOn(series, field, row);
		const shown = (field: FieldDescription, row: DraftRow | undefined) =>
			row === undefined
				? ({ kind: "none" } as const)
				: shownOf(field, row.body, row.key, seriesOf(field, row), i18n, words);
		const missing = (field: FieldDescription, row: DraftRow | undefined) =>
			row !== undefined && isMissing(field, row, series);
		// Under a series only the draft holds, the saved value is the static one.
		const savedText = (
			field: FieldDescription,
			row: DraftRow,
			seriesHeld: boolean,
		) => {
			const saved = row.saved?.[field.name];
			const held = seriesHeld
				? shownOf(field, row.saved ?? row.body, row.key, NO_SERIES, i18n, words)
				: undefined;
			const text =
				held === undefined
					? shownOrEmpty(
							i18n,
							isNumeric(field) ? unboundedAsNumber(saved) : saved,
						)
					: held.kind === "none"
						? t`empty`
						: held.text;
			return t`Draft · saved value ${text}`;
		};
		// A created row is the draft's whole, and a deleted one shows no edit.
		const draftHeld = (field: FieldDescription, row: DraftRow) =>
			(row.status === undefined || row.status === "updated") &&
			stepsOf(draftSeries, field.name, row.key) !== undefined;
		const columnFilter = (
			colId: string,
			filter: DataGridColumn<DraftRow>["filter"],
		): Partial<DataGridColumn<DraftRow>> =>
			checks
				? { filter: false, headerFilter: <ColumnChecklist colId={colId} /> }
				: { filter };
		const fieldColumn = (field: FieldDescription): DataGridColumn<DraftRow> => {
			const canEdit = editableIn(field, series, type);
			const editsInCell = (row: DraftRow) =>
				scope.current !== undefined &&
				canEdit(row) &&
				scope.current.editable(row);
			const expression = isExpressionField(type, field.name);
			const counted = seriesCounts.get(field.name) ?? 0;
			const isBool = isTrueFalse(field);
			const flip = (row: DraftRow) => {
				const edit = scope.current?.edit;
				if (
					edit === undefined ||
					!canEdit(row) ||
					scope.current?.editable(row) === false
				)
					return false;
				const value = missing(field, row)
					? undefined
					: isSet(row.body, field.name)
						? row.body[field.name]
						: field.default;
				edit(row, field.name, value !== true);
				return true;
			};
			return {
				colId: field.name,
				headerName: field.name,
				headerHint: field.display_name,
				exportHeader: field.name,
				...(counted > 0 && {
					headerBadge: (
						<Badge
							variant="outline"
							{...(seriesLink && {
								render: (
									<Link
										{...seriesLink(field.name)}
										// A grid header sorts on a click that reaches it.
										onClick={(event) => event.stopPropagation()}
									/>
								),
							})}
						>
							<ChartLineIcon />
							{t`${i18n.number(counted)} series`}
						</Badge>
					),
				}),
				...((hasFieldHelp(field) || expression) && {
					headerEnd: (
						<FieldHelp
							label={field.display_name}
							attribute={field.name}
							unit={field.unit}
							description={field.description}
							link={
								expression
									? {
											href: EXPRESSION_LANGUAGE_URL,
											text: t`The expression language`,
										}
									: undefined
							}
						/>
					),
				}),
				// Sort and the column filter take the number a numeric cell shows, and the
				// text any other shows; a series, a dash or a numeric field's curve is no
				// value, as a text among the numbers would break the sort.
				valueGetter: ({ data }) => {
					if (missing(field, data)) return null;
					const cell = shown(field, data);
					if (cell.kind === "none" || cell.kind === "series") return null;
					if (isNumeric(field)) {
						const value = unboundedAsNumber(cell.value);
						return typeof value === "number" ? value : null;
					}
					return cell.text;
				},
				// Matches "1500" as well as the "1,500" the cell shows, and "Infinity" as well
				// as its "∞".
				getQuickFilterText: ({ data }) => {
					if (missing(field, data)) return "";
					const cell = shown(field, data);
					if (cell.kind === "none") return "";
					return cell.kind !== "series" &&
						typeof unboundedAsNumber(cell.value) === "number"
						? `${cell.text} ${cell.value}`
						: cell.text;
				},
				...(isBool && { cellRendererParams: BOOL_CELL_PARAMS }),
				cellRenderer: ({ data }: DataGridCellProps<DraftRow>) => {
					if (data === undefined) return null;
					if (missing(field, data))
						return (
							<Refused refusals={refusals} row={data.key} field={field.name}>
								<Missing
									message={requiredMessage(field)}
									titled={
										refusalAt(refusals, data.key, field.name) === undefined
									}
								/>
							</Refused>
						);
					const cell = shown(field, data);
					const held = draftHeld(field, data);
					// A chip sits at the start of its cell, as the boards draw it, a number at the end.
					const numeric = isNumeric(field) && cell.kind !== "series";
					const changed =
						held ||
						(data.status !== "deleted" && data.changed.includes(field.name));
					const plain =
						isBool && (cell.kind === "value" || cell.kind === "default") ? (
							<BoolCell
								label={t`${field.display_name} of ${data.body.name}`}
								checked={cell.value === true}
								fallback={cell.kind !== "value"}
								readOnly={!editable || !editsInCell(data)}
								onFlip={() => flip(data)}
							/>
						) : cell.kind === "none" ? (
							<span className="text-foreground-faint">—</span>
						) : expression ? (
							<ExpressionCell row={data} text={cell.text} />
						) : cell.kind === "series" ? (
							<span
								data-slot="series-cell"
								className="flex h-full w-full min-w-0 items-center"
							>
								{opensSeries ? (
									<SeriesChip
										row={data}
										field={field}
										text={cell.text}
										short={cell.short}
										draft={held}
										onOpen={() => openSeries.current?.(data, field)}
										savedSteps={
											stepsOf(draftSeries, field.name, data.key) === undefined
												? stepsOf(seriesOf(field, data), field.name, data.key)
												: undefined
										}
									/>
								) : (
									<SeriesChipFace
										text={cell.text}
										short={cell.short}
										draft={held}
									/>
								)}
							</span>
						) : (
							<CellText
								text={cell.text}
								fallback={cell.kind === "default"}
								swatch={
									field.name === "color" ? cssColour(cell.text) : undefined
								}
							/>
						);
					const startable =
						addsSeries && cell.kind !== "series" && canStartSeries(field, data);
					const value = (
						<Refused
							refusals={refusals}
							row={data.key}
							field={field.name}
							numeric={numeric}
						>
							<Gone
								field={field}
								row={data}
								titled={refusalAt(refusals, data.key, field.name) === undefined}
							>
								{startable ? (
									<span className="flex w-full min-w-0 items-center gap-2">
										{!numeric && plain}
										<button
											type="button"
											tabIndex={-1}
											aria-label={t`Add series for ${field.name} of ${data.body.name}`}
											onClick={(event) => {
												event.stopPropagation();
												addSeries.current?.(data, field);
											}}
											className={cn(
												"hidden h-6 shrink-0 items-center gap-1 rounded-md border border-border-strong bg-card px-2 text-foreground text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [.ag-cell-focus_&]:inline-flex [.ag-cell:hover_&]:inline-flex",
												!numeric && "ms-auto",
											)}
										>
											<PlusIcon className="size-3" />
											{t`Add series`}
										</button>
										{numeric && (
											<span className="ms-auto flex min-w-0">{plain}</span>
										)}
									</span>
								) : (
									plain
								)}
							</Gone>
						</Refused>
					);
					return changed ? (
						<DraftedCell
							row={data}
							field={field.name}
							label={field.display_name}
							numeric={numeric}
							saved={expression ? undefined : savedText(field, data, held)}
							revertible={!held}
						>
							{value}
						</DraftedCell>
					) : (
						value
					);
				},
				exportValue: (row) =>
					exportValue(field, row.body, row.key, seriesOf(field, row)),
				// A cell shows set or default, which its value cannot tell apart.
				equals: () => false,
				...columnFilter(field.name, isNumeric(field) ? "number" : "text"),
				numeric: isNumeric(field),
				nameAtStart: true,
				hide: !visible.has(field.name),
				initialWidth: columnWidth(field.name, besideName(counted)),
				minWidth: headerWidth(field.name, besideName(counted)),
				...(field.is_output && {
					cellClass: `${OUTPUT_CELL_CLASS} text-foreground-secondary`,
				}),
				...((expression || isMultilineField(type, field.name)) && {
					onOpen: (row: DraftRow) => {
						if (!editsInCell(row)) openInForm.current?.(row, field.name);
					},
				}),
				...(editable && {
					editable: editsInCell,
					editor: isBool ? BoolEditor : FieldEditor,
				}),
				...(editable && isBool && { onSpace: flip }),
			};
		};
		const groups: DataGridColumnGroup<DraftRow>[] = [];
		for (const field of shownFields) {
			const key = field.group ?? "other";
			const own = [
				fieldColumn(field),
				...(beside?.[field.name] ?? []).map((column) => ({
					...column,
					...(column.colId !== undefined &&
						columnFilter(column.colId, column.filter)),
					hide: !visible.has(field.name),
				})),
			];
			const last = groups.at(-1);
			if (last?.groupId === key) last.children.push(...own);
			else {
				groups.push({
					groupId: key,
					headerName: labels[field.group ?? "other"],
					band: (field.group && GROUP_BANDS[field.group]) ?? GREY_BAND,
					children: own,
				});
			}
		}
		return [
			{
				groupId: "identity",
				headerName: t`Identity`,
				band: GREY_BAND,
				muted: true,
				children: identity?.map((column) =>
					column.colId === "name"
						? {
								...column,
								...columnFilter("name", "text"),
								...(editable && {
									editable: (row: DraftRow) =>
										row.status !== "deleted" &&
										scope.current?.rename !== undefined &&
										scope.current.editable(row),
									editor: NameEditor,
								}),
							}
						: column,
				) ?? [
					{
						colId: "name",
						headerName: "name",
						valueGetter: ({ data }) => data?.body.name,
						cellRenderer: ({ data }: DataGridCellProps<DraftRow>) => {
							if (data === undefined) return null;
							return (
								<span className="flex w-full min-w-0 items-center gap-1">
									<span className="min-w-0 flex-1">
										<NameCell data={data} refusals={refusals} />
									</span>
									{nameNote?.(data)}
								</span>
							);
						},
						exportValue: (row) => row.body.name,
						// A delete or a restore leaves the name as it was.
						equals: () => false,
						pinned: "left",
						...columnFilter("name", "text"),
						initialWidth: noted ? NOTED_NAME_WIDTH : 170,
						minWidth: noted ? NOTED_NAME_WIDTH : 160,
						cellClass: "font-medium",
						...(editable && {
							editable: (row: DraftRow) =>
								row.status !== "deleted" &&
								scope.current?.rename !== undefined &&
								scope.current.editable(row),
							editor: NameEditor,
						}),
					} satisfies DataGridColumn<DraftRow>,
				],
			},
			...groups,
		];
	}, [
		shownFields,
		visible,
		series,
		draftSeries,
		labels,
		identity,
		t,
		i18n,
		editable,
		refusals,
		beside,
		nameNote,
		noted,
		seriesCounts,
		opensSeries,
		addsSeries,
		seriesLink,
		type,
		checks,
	]);

	return (
		<DeletedReferenceContext value={deletedReference}>
			<ExpressionMarksContext value={expressionMarks}>
				<SeriesCardSource value={seriesCard}>
					<SeriesOpensContext value={chipOpens}>
						<SeriesOpenedContext value={openedSeries}>
							<EditScopeContext value={editorScope}>
								<LiveRowsContext value={liveRows}>
									<SetCellsContext value={writes?.set}>
										<ColumnChecklistContext value={checklists}>
											<DataGrid<DraftRow>
												{...grid}
												ref={ref}
												aria-label={label}
												look="sheet"
												headerEndOnHover
												fitContent
												fillWidth
												framed={false}
												columns={columns}
												rows={shownRows}
												rowId={tickId}
												rowClasses={shownClasses}
												uncounted={isDeleted}
												quickFilter={quickFilter}
												rowFilter={rowFilter}
												onShownChange={usage.onShownChange}
												onUsage={usage.onUsage}
												noRows={noRows}
												focusCell={focusCell}
												onSelectionChange={onSelectionChange}
												onShownSelectionChange={onShownSelectionChange}
												selected={onSelectionChange && tickedKeys}
												cellRange
												onCellRangeClear={writes?.clear}
												onCellRangeFillDown={writes?.fillDown}
												onCellRangeSpace={writes?.space}
												onPaste={writes?.paste}
												menuItems={menuItems}
												onFocusCellUsed={onFocusCellUsed}
											/>
										</ColumnChecklistContext>
									</SetCellsContext>
									{writes?.dialog}
								</LiveRowsContext>
							</EditScopeContext>
						</SeriesOpenedContext>
					</SeriesOpensContext>
				</SeriesCardSource>
			</ExpressionMarksContext>
		</DeletedReferenceContext>
	);
}

// A double-click on the box is the box's to handle, not a request for the editor.
const BOOL_CELL_PARAMS = {
	suppressMouseEventHandling: ({ event }: { event: Event | null }) =>
		event?.type === "dblclick" &&
		event.target instanceof Element &&
		event.target.closest("[role=checkbox]") !== null,
};

// Out of the tab order, so Enter on the cell opens its editor rather than pressing the
// box.
function BoolCell({
	label,
	checked,
	fallback,
	readOnly,
	onFlip,
}: {
	label: string;
	checked: boolean;
	fallback: boolean;
	readOnly: boolean;
	onFlip: () => void;
}) {
	const clicks = useRef(1);
	return (
		<span className="flex h-full items-center">
			<Checkbox
				aria-label={label}
				tabIndex={-1}
				checked={checked}
				readOnly={readOnly}
				// The cell takes focus, not the box: the first edit unmounts the box when
				// it marks the cell changed, which would drop focus out of the grid.
				onMouseDown={(event) => {
					event.preventDefault();
					event.currentTarget
						.closest<HTMLElement>('[role="gridcell"]')
						?.focus();
				}}
				onClick={(event) => {
					clicks.current = event.detail;
				}}
				onCheckedChange={() => {
					if (clicks.current <= 1) onFlip();
				}}
				className={cn(
					"border-foreground-faint",
					fallback && "opacity-60",
					readOnly && "cursor-default",
				)}
			/>
		</span>
	);
}

function CellText({
	text,
	fallback,
	swatch,
}: {
	text: string;
	fallback: boolean;
	swatch: string | undefined;
}) {
	const shown = (
		<span
			className={cn(
				"min-w-0 truncate",
				// An italic glyph overhangs its box; the margin keeps it in line with numbers.
				fallback && "-me-0.5 pe-0.5 text-foreground-faint italic",
			)}
		>
			{text}
		</span>
	);
	if (swatch === undefined) return shown;
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			<span
				aria-hidden
				className="size-3 shrink-0 rounded-sm border border-border-strong"
				style={{ backgroundColor: swatch }}
			/>
			{shown}
		</span>
	);
}
