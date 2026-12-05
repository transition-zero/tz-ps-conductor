import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type {
	ComponentDraft,
	Constraint,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	createContext,
	type ReactNode,
	use,
	useCallback,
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
	type PastedCell,
} from "@/components/data-grid";
import { PopupContainer } from "@/components/popup-container";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { AddRow } from "@/features/components/add-row";
import { ChangedFilter } from "@/features/components/changed-filter";
import { ADD_OUTLINE } from "@/features/components/constants";
import { DraftMark } from "@/features/components/draft-mark";
import { FullViewButton } from "@/features/components/full-view-button";
import { GridBesidePanel } from "@/features/components/grid-beside-panel";
import { ResultsBanner } from "@/features/components/results-banner";
import { SkippedList } from "@/features/components/skipped-list";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import {
	TypeCard,
	TypeCardHeader,
	TypeCardSkeleton,
} from "@/features/components/type-card";
import { useChangedOnly } from "@/features/components/use-changed-only";
import { useFullView } from "@/features/components/use-full-view";
import { SetCellsContext } from "@/features/components/use-range-writes";
import {
	exportShown,
	keptAs,
	notWritten,
	type SkippedCells,
	tickId,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	addConstraint,
	clashOf,
	constraintNameKey,
	constraintNameProblem,
	constraintNameTaken,
	constraintRows,
	copyName,
	deleteConstraints,
	descriptionProblem,
	editConstraint,
	namesTaken,
	restoreConstraint,
	revertConstraintCells,
	revertConstraintField,
	rowConstraint,
	sameDescription,
	takenBesides,
	trimName,
} from "@/features/constraints/constraint-draft";
import {
	ConstraintPanel,
	type ConstraintPanelEditing,
} from "@/features/constraints/constraint-panel";
import {
	cellsCsv,
	type Figures,
	type ResultCell,
	type ShownResult,
} from "@/features/constraints/constraint-results";
import { useConstraintResults } from "@/features/constraints/use-constraint-results";
import { type Draft, type DraftRow, toBatch } from "@/features/drafts/draft";
import { componentPart, constraintPart } from "@/features/drafts/record";
import { draftKey, updateConstraints } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useDraftUndo, watchStep } from "@/features/drafts/use-draft-undo";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import type { BatchRefusal } from "@/features/drafts/utils";
import { ExpressionText } from "@/features/expressions/expression-text";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { shownNumber } from "@/lib/format-number";
import { unguardFormula } from "@/lib/formula-guard";
import { saveFile } from "@/lib/save-file";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	ChevronDownIcon,
	ChevronRightIcon,
	Download,
	PlusIcon,
	Trash2Icon,
	Undo2Icon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const NONE: Constraint[] = [];
const NO_KEYS: readonly string[] = [];
const NO_CHANGES: readonly string[] = [];

// A cell of a constraint, opened under its row, or the line that ends them: the rest
// to open, and the export.
type Line = { of: string } & ({ cell: ResultCell } | { more: number });

// No stored name holds it, so a line's id is never a constraint's.
const LINE_SEPARATOR = "\u0000";

interface GridRow extends DraftRow {
	// Under Results. A line repeats its constraint's, so a sort or a filter keeps it with
	// its constraint.
	result?: ShownResult;
	line?: Line;
	open?: boolean;
}

// The constraint's cells shown before the line that opens the rest.
const FIRST_CELLS = 4;

const RESULT_FIELDS: readonly ResultField[] = [
	"value",
	"slack",
	"dual",
	"binding",
];

const isChanged = (row: DraftRow) =>
	row.status !== undefined || row.changed.length > 0;

function firstOfEachName(rows: readonly DraftRow[]): DraftRow[] {
	const seen = new Set<string>();
	return rows.filter((row) => {
		const key = constraintNameKey(asText(row.body.name));
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}
const isDeleted = (row: DraftRow) => row.status === "deleted";
const isLine = (row: GridRow) => row.line !== undefined;
const isConstraint = (row: GridRow) => row.line === undefined;
const uncounted = (row: GridRow) => isDeleted(row) || isLine(row);
const ROW_CLASSES = { "opacity-50": isDeleted, "bg-muted/50": isLine };

type ResultField = keyof Figures;

// Opens or closes a constraint's cells, opens all of them, or exports them; read by the
// cells so the columns are not built again.
interface Opening {
	toggle: (key: string) => void;
	all: (key: string) => void;
	exportCells: (key: string) => void;
}

const OpeningContext = createContext<Opening | undefined>(undefined);

// What a sort and a filter read: a constraint's figure, or the summary its row shows of
// its cells. A line reads its constraint's, so it stays with it.
function sortValue(result: ShownResult | undefined, field: ResultField) {
	if (result?.kind === "one") return result.figures[field];
	if (result?.kind !== "cells") return null;
	if (field === "slack") return result.slack;
	if (field === "dual") return result.dual;
	return null;
}

// How many cells bind, of how many: one for a constraint with one row.
function bindingCount(
	result: ShownResult | undefined,
): [binds: number, of: number] | null {
	if (result?.kind === "one")
		return result.figures.binding === null
			? null
			: [result.figures.binding ? 1 : 0, 1];
	return result?.kind === "cells" ? [result.binds, result.cells.length] : null;
}

function byBinding(
	a: ShownResult | undefined,
	b: ShownResult | undefined,
): number {
	const left = bindingCount(a);
	const right = bindingCount(b);
	if (left === null || right === null)
		return left === right ? 0 : left === null ? -1 : 1;
	return left[0] - right[0] || left[1] - right[1];
}

// A spreadsheet reads 1 and 0, as the cells' CSV writes binding.
const exported = (figure: number | boolean | null) =>
	typeof figure === "boolean" ? (figure ? 1 : 0) : figure;

function figureOf(row: GridRow, field: ResultField) {
	if (row.line !== undefined)
		return "cell" in row.line ? row.line.cell.figures[field] : null;
	return row.result?.kind === "one" ? row.result.figures[field] : null;
}

// The cell itself, which is what takes focus, says whether a constraint's cells are open.
function ResultCellFigure(
	props: DataGridCellProps<GridRow> & { field: ResultField },
) {
	const { data, field, eGridCell } = props;
	const expands =
		field === "value" &&
		data?.line === undefined &&
		data?.result?.kind === "cells";
	const open = data?.open === true;
	useLayoutEffect(() => {
		if (expands) eGridCell.setAttribute("aria-expanded", String(open));
		else eGridCell.removeAttribute("aria-expanded");
	}, [eGridCell, expands, open]);
	return <ResultFigure {...props} />;
}

function ResultFigure({
	data,
	field,
}: DataGridCellProps<GridRow> & { field: ResultField }) {
	const { t, i18n } = useLingui();
	if (data === undefined) return null;
	const { result, line } = data;
	if (line !== undefined && !("cell" in line)) return null;
	const faint = (text: string) => (
		<span className="text-foreground-faint">{text}</span>
	);
	const yesNo = (binds: boolean) =>
		binds ? <span className="text-brand">{t`Yes`}</span> : t`No`;
	if (line === undefined && result?.kind === "note")
		return field === "value" ? (
			<span title={result.text} className="block min-w-0 truncate text-start">
				{result.text}
			</span>
		) : null;
	if (line === undefined && result?.kind === "not-stored")
		return field === "binding" ? faint(t`Duals not stored`) : faint("—");
	if (line === undefined && result?.kind === "cells") {
		const count = result.cells.length;
		const least = field === "slack" ? result.slack : result.dual;
		const binds = i18n.number(result.binds);
		const of = i18n.number(count);
		if (field === "value")
			return (
				<>
					{plural(count, { one: "# cell", other: "# cells" })}
					<span className="sr-only">
						{data.open ? t`Enter hides its cells` : t`Enter shows its cells`}
					</span>
				</>
			);
		if (field === "binding")
			return (
				<span className={cn(result.binds > 0 && "text-brand")}>
					{t`${binds} of ${of}`}
				</span>
			);
		return least === null ? faint("—") : t`min ${shownNumber(i18n, least)}`;
	}
	const figure = figureOf(data, field);
	if (figure === null) return faint("—");
	return typeof figure === "boolean"
		? yesNo(figure)
		: shownNumber(i18n, figure);
}

// What a cell writes through; absent on an earlier version.
interface Editing {
	rename: (row: DraftRow, to: string) => void;
	describe: (row: DraftRow, text: string) => void;
	revert: (row: DraftRow, field: string) => void;
	taken: (row: DraftRow) => readonly string[];
}

const EditingContext = createContext<Editing | undefined>(undefined);

const NO_REFUSALS: readonly BatchRefusal[] = [];

// The last save's refusals of a constraint, by the grid's key.
const RefusalsContext = createContext<readonly BatchRefusal[]>(NO_REFUSALS);

// The server's text, as received, on the cell it refused; a refusal of no field is
// shown on the name.
function refused<P extends DataGridCellProps<GridRow>>(
	field: string,
	Cell: (props: P) => ReactNode,
) {
	return function RefusedCell(props: P) {
		const { t } = useLingui();
		const row = props.data;
		const refusal = use(RefusalsContext).find(
			(each) =>
				row !== undefined &&
				each.entry.name === tickId(row) &&
				(each.field ?? "name") === field,
		);
		if (refusal === undefined) return <Cell {...props} />;
		const { message } = refusal;
		return (
			<span
				title={message}
				className="flex w-full min-w-0 items-center gap-1 text-destructive"
			>
				<span
					aria-hidden
					className="pointer-events-none absolute inset-y-0 start-0 w-0.5 bg-destructive"
				/>
				<Cell {...props} />
				<span className="sr-only">{t`Refused: ${message}`}</span>
			</span>
		);
	};
}

interface Written {
	count: number;
	skipped: SkippedCells[];
	// The write's Undo step; none when it wrote nothing.
	step: number | undefined;
}

const asText = (value: unknown) => (typeof value === "string" ? value : "");

// The corner mark and, while the grid edits, the Revert of a cell the draft changes.
function Changed({
	row,
	field,
	label,
	children,
}: {
	row: DraftRow;
	field: string;
	label: string;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const editing = use(EditingContext);
	if (row.status !== "updated" || !row.changed.includes(field)) return children;
	const saved = asText(row.saved?.[field]);
	const name = row.key;
	return (
		<span
			// The expression's hover card already shows it whole; a native title would stack.
			title={
				field === "expression" ? undefined : t`Draft · saved value ${saved}`
			}
			className="group/cell flex w-full min-w-0 items-center gap-1"
		>
			<DraftMark label={t`Edited in your draft`} />
			{children}
			{editing !== undefined && (
				<button
					type="button"
					tabIndex={-1}
					aria-label={t`Revert ${label} of ${name}`}
					onClick={(event) => {
						event.stopPropagation();
						editing.revert(row, field);
					}}
					className="order-last text-muted-foreground opacity-0 outline-none hover:text-foreground group-hover/cell:opacity-100"
				>
					<Undo2Icon className="size-3.5" />
				</button>
			)}
		</span>
	);
}

function LineName({ line }: { line: Line }) {
	const { t } = useLingui();
	const opening = use(OpeningContext);
	if (!("cell" in line)) {
		if (line.more === 0) return null;
		const more = plural(line.more, { one: "# more", other: "# more" });
		return (
			<button
				type="button"
				tabIndex={-1}
				onClick={() => opening?.all(line.of)}
				className="ps-6 text-foreground-secondary outline-none hover:text-foreground hover:underline"
			>
				{more}
			</button>
		);
	}
	const { componentType, sharedName, timestep } = line.cell;
	const component =
		sharedName && line.cell.component !== null && componentType !== null
			? t`${line.cell.component} (${componentType})`
			: line.cell.component;
	const label =
		component !== null && timestep !== null
			? t`${component} · ${timestep}`
			: (component ?? timestep ?? "");
	return <span className="block truncate ps-6 font-normal">{label}</span>;
}

function ExportCells({ line }: { line: Line }) {
	const { t } = useLingui();
	const opening = use(OpeningContext);
	if ("cell" in line || opening === undefined) return null;
	return (
		<button
			type="button"
			tabIndex={-1}
			onClick={() => opening.exportCells(line.of)}
			className="flex items-center gap-1.5 text-foreground-secondary outline-none hover:text-foreground hover:underline"
		>
			<Download className="size-3.5" />
			{t`Export cells`}
		</button>
	);
}

function OpenCells({ row }: { row: GridRow }) {
	const { t } = useLingui();
	const opening = use(OpeningContext);
	if (opening === undefined) return null;
	const name = row.key;
	return (
		<button
			type="button"
			tabIndex={-1}
			aria-expanded={row.open === true}
			aria-label={t`Show the cells of ${name}`}
			onClick={() => opening.toggle(row.key)}
			className="flex size-4 shrink-0 items-center justify-center text-muted-foreground outline-none hover:text-foreground"
		>
			{row.open ? (
				<ChevronDownIcon className="size-3.5" />
			) : (
				<ChevronRightIcon className="size-3.5" />
			)}
		</button>
	);
}

function NameCell({ data }: DataGridCellProps<GridRow>) {
	const { t } = useLingui();
	if (data === undefined) return null;
	if (data.line !== undefined) return <LineName line={data.line} />;
	const name = asText(data.body.name);
	return (
		<span className="flex w-full min-w-0 items-center gap-1">
			{data.result?.kind === "cells" && <OpenCells row={data} />}
			<span className="min-w-0 flex-1">
				{data.status === "created" ? (
					<span className="block truncate">
						<DraftMark label={t`Added in your draft`} />
						{name}
					</span>
				) : (
					<Changed row={data} field="name" label={t`Name`}>
						<span
							className={cn(
								"block min-w-0 truncate",
								isDeleted(data) && "line-through",
							)}
						>
							{name}
						</span>
					</Changed>
				)}
			</span>
		</span>
	);
}

function ExpressionCell({ data }: DataGridCellProps<GridRow>) {
	const { t } = useLingui();
	if (data === undefined) return null;
	const expression = asText(data.body.expression);
	return (
		<Changed row={data} field="expression" label={t`Expression`}>
			<Tooltip>
				<TooltipTrigger
					render={<span className="block min-w-0 truncate font-mono" />}
				>
					<ExpressionText text={expression} />
				</TooltipTrigger>
				<TooltipContent className="max-w-xl font-mono break-all whitespace-pre-wrap">
					{expression}
				</TooltipContent>
			</Tooltip>
		</Changed>
	);
}

function DescriptionCell({ data }: DataGridCellProps<GridRow>) {
	const { t } = useLingui();
	if (data === undefined) return null;
	const description = asText(data.body.description);
	return (
		<Changed row={data} field="description" label={t`Description`}>
			<span className="block min-w-0 truncate text-foreground-secondary">
				{description}
			</span>
		</Changed>
	);
}

const RefusedName = refused("name", NameCell);
const RefusedExpression = refused("expression", ExpressionCell);
const RefusedDescription = refused("description", DescriptionCell);

function NameEditor({
	row,
	close,
	cell,
	typed,
	range,
}: DataGridEditorProps<GridRow>) {
	const { t } = useLingui();
	const editing = use(EditingContext);
	const setCells = use(SetCellsContext);
	const own = asText(row.body.name);
	return (
		<TextCellEditor<string>
			label={t`Name of ${row.key}`}
			initial={own}
			typed={typed}
			cell={cell}
			check={(text) => {
				const held = constraintNameTaken(text, own, editing?.taken(row) ?? []);
				const problem =
					constraintNameProblem(text) ??
					(held === undefined ? undefined : t`${held} is already in use.`);
				return problem === undefined
					? { value: trimName(text) }
					: { error: problem };
			}}
			onCommit={(name) => {
				if (editing === undefined) return undefined;
				editing.rename(row, name);
				return {
					landed: (each) => each.body.name === name,
					rowId: tickId(row),
				};
			}}
			onCommitRange={
				range === undefined || setCells === undefined
					? undefined
					: (text) =>
							// The edited row claims the name before the others it is written to.
							setCells(
								{
									...range,
									rowIds: [
										tickId(row),
										...range.rowIds.filter((id) => id !== tickId(row)),
									],
								},
								text,
							)
			}
			onKeep={() => {}}
			close={close}
		/>
	);
}

function DescriptionEditor({
	row,
	close,
	cell,
	typed,
	range,
}: DataGridEditorProps<GridRow>) {
	const { t } = useLingui();
	const editing = use(EditingContext);
	const setCells = use(SetCellsContext);
	return (
		<TextCellEditor<string>
			label={t`Description of ${row.key}`}
			initial={asText(row.body.description)}
			typed={typed}
			cell={cell}
			check={(text) => {
				const problem = descriptionProblem(text);
				return problem === undefined ? { value: text } : { error: problem };
			}}
			onCommit={(text) => {
				if (editing === undefined) return undefined;
				editing.describe(row, text);
				return keptAs("description", text);
			}}
			onCommitRange={
				range === undefined || setCells === undefined
					? undefined
					: (text) => setCells(range, text)
			}
			onKeep={() => {}}
			close={close}
		/>
	);
}

type Opened = { mode: "read" | "edit" | "add"; key?: string };

export interface CustomConstraintsProps {
	project: string;
	name: string;
	version?: string;
}

export function CustomConstraints({
	project,
	name,
	version,
}: CustomConstraintsProps) {
	const { t, i18n } = useLingui();
	const title = useId();
	const panelHeading = useId();
	const grid = useRef<DataGridHandle>(null);
	const [quickFilter, setQuickFilter] = useState("");
	const [view, setView] = useState<{ count: number; filtered: boolean }>();
	const onShownChange = useCallback(
		(count: number, filtered: boolean) =>
			setView((was) =>
				was?.count === count && was.filtered === filtered
					? was
					: { count, filtered },
			),
		[],
	);
	const [opened, setOpened] = useState<Opened & { source?: DraftRow }>();
	// By `tickId`, so an added row keeps its tick through a rename.
	const [ticked, setTicked] = useState<readonly string[]>(NO_KEYS);
	const [shownTicked, setShownTicked] = useState<readonly string[]>(NO_KEYS);
	const [focus, setFocus] = useState<{ rowId: string; colId: string }>();
	const aimed = useSaveVersion((state) => state.focus);
	const target =
		aimed?.version === version &&
		aimed?.project === project &&
		aimed.name === name &&
		aimed.type === CUSTOM_CONSTRAINTS
			? aimed
			: undefined;
	// Go to cell shows its row, as the component grid's clears what hides it.
	const [seenTarget, setSeenTarget] = useState(target);
	if (target !== seenTarget) {
		setSeenTarget(target);
		if (target !== undefined) setQuickFilter("");
	}
	const recordKey = draftKey(project, name);
	const held = useSaveVersion(
		(state) => state.refused[recordKey] ?? NO_REFUSALS,
	);
	const refusals = useMemo(
		() =>
			version !== undefined
				? NO_REFUSALS
				: held.filter((each) => each.entry.type === CUSTOM_CONSTRAINTS),
		[held, version],
	);
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	const framework = network.data?.framework ?? "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const saved = network.data?.constraints ?? NONE;
	const record = useDraftRecord(project, name, version === undefined);
	const part = constraintPart(record);
	const rows = useMemo(() => constraintRows(part, saved), [part, saved]);
	const changedOnly = useChangedOnly(version);
	const changedCount = rows.filter(isChanged).length;
	// The banner reads the same status, so the two never disagree.
	const solved = network.data?.status === "succeeded";
	const {
		resultOf,
		loading: resultsLoading,
		failure,
	} = useConstraintResults(network.data, solved);
	const latestResult = useRef(resultOf);
	useLayoutEffect(() => {
		latestResult.current = resultOf;
	}, [resultOf]);
	// Each constraint whose cells are open, and whether all of them are.
	const [openCells, setOpenCells] = useState<ReadonlyMap<string, boolean>>(
		() => new Map(),
	);
	const opening = useMemo(
		(): Opening => ({
			toggle: (key) =>
				setOpenCells((was) => {
					const next = new Map(was);
					if (next.has(key)) next.delete(key);
					else next.set(key, false);
					return next;
				}),
			all: (key) => setOpenCells((was) => new Map(was).set(key, true)),
			exportCells: (key) => {
				const result = latestResult.current(key);
				if (result?.kind !== "cells") return;
				saveFile(
					`${name}-${key}.csv`,
					new Blob([cellsCsv(result)], { type: "text/csv" }),
				);
				track("results_exported", { what: "constraint_results" });
			},
		}),
		[name],
	);
	const gridRows = useMemo((): GridRow[] => {
		const listed = changedOnly ? rows.filter(isChanged) : rows;
		return listed.flatMap((row): GridRow[] => {
			// A row the draft changes has no results of its own.
			const result = row.status === undefined ? resultOf(row.key) : undefined;
			const all = openCells.get(row.key);
			const open = result?.kind === "cells" && all !== undefined;
			const own: GridRow = { ...row, result, open };
			if (!open) return [own];
			const shown = all ? result.cells : result.cells.slice(0, FIRST_CELLS);
			const lines = shown.map(
				(cell, at): GridRow => ({
					key: `${row.key}${LINE_SEPARATOR}${at}`,
					body: row.body,
					changed: NO_CHANGES,
					result,
					line: { of: row.key, cell },
				}),
			);
			return [
				own,
				...lines,
				{
					key: `${row.key}${LINE_SEPARATOR}end`,
					body: row.body,
					changed: NO_CHANGES,
					result,
					line: { of: row.key, more: result.cells.length - shown.length },
				},
			];
		});
	}, [rows, changedOnly, resultOf, openCells]);
	const focusCell = useMemo(
		() =>
			target === undefined ? focus : { rowId: target.key, colId: target.field },
		[target, focus],
	);
	const base =
		version === undefined ? (network.data?.version_id ?? undefined) : undefined;
	const components = componentPart(record);
	const draftBase = record?.baseVersion;
	// The check and Matches read what the draft rests on, its own base, with its
	// component operations, so a draft behind the network is checked where it applies.
	const draft = useMemo((): ComponentDraft | undefined => {
		if (draftBase === undefined) return undefined;
		const operations =
			components === undefined
				? []
				: toBatch(components, "", "").batch.operations;
		return { version_id: draftBase, operations };
	}, [components, draftBase]);
	// `edit` runs again on another tab's draft until stored, and gives `refuse` each
	// reason it left a change out of that draft. Once stored, `stored` hears the reasons
	// of the run that landed.
	const write = useCallback(
		(
			edit: (part: Draft, refuse: (why: string) => void) => Draft,
			keepEmptied = false,
			stored?: (refused: string[]) => void,
		) => {
			if (base === undefined) return undefined;
			let refused: string[] = [];
			const replay = (part: Draft) => {
				refused = [];
				return edit(part, (why) => refused.push(why));
			};
			return useDraftUndo.getState().undoable(
				project,
				name,
				() =>
					updateConstraints(project, name, base, replay, (outcome) => {
						if (outcome === "stored") stored?.(refused);
					}),
				keepEmptied,
			);
		},
		[base, project, name],
	);
	// A change the draft refused, for a write that says nothing else.
	const told = useCallback(
		(row: Constraint | DraftRow, added = false) => {
			const named = "body" in row ? asText(row.body.name) : row.name;
			return (refused: string[]) => {
				for (const why of refused)
					toast.add({
						title: added
							? t`${named} was not added: ${why}`
							: t`${named} was not changed: ${why}`,
						type: "error",
					});
			};
		},
		[t],
	);
	const editable = base !== undefined;
	// The last save's marks on the cells a stored write changed, a field each, as the
	// component grid clears its own; `undefined` clears every field of the row.
	const settled = useCallback(
		(cells: readonly { row: DraftRow; field?: string }[]) => {
			const state = useSaveVersion.getState();
			state.clearRefusals(
				recordKey,
				CUSTOM_CONSTRAINTS,
				cells.flatMap(({ row, field }) =>
					field === undefined ? [] : [{ name: tickId(row), field }],
				),
			);
			for (const { row, field } of cells)
				if (field === undefined)
					state.clearRefusal(recordKey, CUSTOM_CONSTRAINTS, tickId(row));
		},
		[recordKey],
	);
	// Once stored: the refusals said, the marks of what landed cleared.
	const landed = useCallback(
		(
			said: (refused: string[]) => void,
			cells: { row: DraftRow; field?: string }[],
		) =>
			(refused: string[]) => {
				said(refused);
				if (refused.length === 0) settled(cells);
			},
		[settled],
	);
	const live = rows.filter((row) => !isDeleted(row));
	const rowOf = (key: string | undefined) =>
		key === undefined ? undefined : rows.find((row) => tickId(row) === key);
	const shownRow = rowOf(opened?.key);
	// A panel whose row left the draft closes, so an Undo that brings the row back does
	// not reopen it.
	if (opened?.key !== undefined && shownRow === undefined) setOpened(undefined);
	// The names another row holds where the edit lands, which may be another tab's draft.
	const takenIn = useCallback(
		(row?: DraftRow) => (next: Draft) => takenBesides(next, saved, row),
		[saved],
	);
	const editing = useMemo(
		(): Editing | undefined =>
			editable
				? {
						rename: (row, to) => {
							void write(
								(part, refuse) =>
									editConstraint(part, row, {}, to, takenIn(row), refuse),
								false,
								landed(told(row), [{ row, field: "name" }]),
							);
						},
						describe: (row, text) => {
							void write(
								(part, refuse) =>
									editConstraint(
										part,
										row,
										{ description: text },
										undefined,
										undefined,
										refuse,
									),
								false,
								landed(told(row), [{ row, field: "description" }]),
							);
						},
						revert: (row, field) =>
							void write(
								(part) => revertConstraintField(part, row, field),
								false,
								landed(() => {}, [{ row, field }]),
							),
						taken: (row) =>
							namesTaken(
								rows,
								rows.find((each) => tickId(each) === tickId(row)),
							),
					}
				: undefined,
		[editable, write, rows, landed, takenIn, told],
	);
	// The control that opened the panel, focused again when no cell can take focus; and
	// a count of panel openings and filter edits, for `applied`.
	const opener = useRef<Element | null>(null);
	const moves = useRef(0);
	const openPanel = useCallback((next: Opened & { source?: DraftRow }) => {
		opener.current = document.activeElement;
		moves.current += 1;
		setOpened(next);
	}, []);
	const changeFilter = useCallback((text: string) => {
		moves.current += 1;
		setQuickFilter(text);
	}, []);
	const openRow = (mode: Opened["mode"], row: DraftRow) =>
		openPanel(
			mode === "add" ? { mode, source: row } : { mode, key: tickId(row) },
		);
	const remove = (chosen: readonly DraftRow[]) => {
		let refusedNames: string[] = [];
		write(
			(part, refuse) => {
				refusedNames = [];
				return deleteConstraints(part, chosen, (row, why) => {
					const named = asText(row.body.name);
					refusedNames.push(named);
					refuse(t`${named} was not deleted: ${why}`);
				});
			},
			true,
			(refused) => {
				for (const title of refused) toast.add({ title, type: "error" });
				settled(
					chosen
						.filter((row) => !refusedNames.includes(asText(row.body.name)))
						.map((row) => ({ row })),
				);
			},
		);
		setTicked(NO_KEYS);
	};
	// Read by the columns' `editable`, which the grid asks as it opens an editor.
	const clash = useRef<(row: DraftRow) => string | undefined>(() => undefined);
	useLayoutEffect(() => {
		clash.current = (row) => clashOf(part, row);
	});
	const lower = t({
		message: "custom constraints",
		context: "inside a sentence",
	});
	const columns = useMemo(
		(): DataGridColumn<GridRow>[] => [
			{
				colId: "name",
				headerName: t`Name`,
				exportHeader: "name",
				valueGetter: ({ data }) => data?.body.name,
				cellRenderer: (props: DataGridCellProps<GridRow>) => (
					<RefusedName {...props} />
				),
				exportValue: (row) => {
					if (row.line === undefined) return asText(row.body.name);
					if (!("cell" in row.line)) return "";
					const { componentType, sharedName, timestep } = row.line.cell;
					const component =
						sharedName &&
						row.line.cell.component !== null &&
						componentType !== null
							? t`${row.line.cell.component} (${componentType})`
							: row.line.cell.component;
					return component !== null && timestep !== null
						? t`${component} · ${timestep}`
						: (component ?? timestep ?? "");
				},
				equals: () => false,
				filter: "text",
				pinned: "left",
				onOpen: (row) => {
					if (row.line !== undefined && !("cell" in row.line))
						opening.all(row.line.of);
				},
				initialWidth: 200,
				minWidth: 160,
				cellClass: "font-medium",
				...(editable && {
					editable: (row: GridRow) =>
						isConstraint(row) &&
						!isDeleted(row) &&
						clash.current(row) === undefined,
					editor: NameEditor,
				}),
			},
			{
				colId: "expression",
				headerName: t`Expression`,
				exportHeader: "expression",
				valueGetter: ({ data }) => data?.body.expression,
				cellRenderer: (props: DataGridCellProps<GridRow>) =>
					props.data?.line === undefined ? (
						<RefusedExpression {...props} />
					) : (
						<ExportCells line={props.data.line} />
					),
				exportValue: (row) => (isLine(row) ? "" : asText(row.body.expression)),
				equals: () => false,
				filter: "text",
				flex: 2,
				minWidth: 240,
				onOpen: (row) => {
					if (row.line !== undefined) {
						if (!("cell" in row.line)) opening.exportCells(row.line.of);
						return;
					}
					openPanel({
						mode: editable && !isDeleted(row) ? "edit" : "read",
						key: tickId(row),
					});
				},
			},
			{
				colId: "description",
				headerName: t`Description`,
				exportHeader: "description",
				valueGetter: ({ data }) => asText(data?.body.description),
				cellRenderer: (props: DataGridCellProps<GridRow>) =>
					props.data?.line === undefined ? (
						<RefusedDescription {...props} />
					) : null,
				exportValue: (row) => (isLine(row) ? "" : asText(row.body.description)),
				equals: () => false,
				filter: "text",
				flex: 1,
				minWidth: 200,
				...(editable && {
					editable: (row: GridRow) =>
						isConstraint(row) &&
						!isDeleted(row) &&
						clash.current(row) === undefined,
					editor: DescriptionEditor,
				}),
			},
			...RESULT_FIELDS.map(
				(field): DataGridColumn<GridRow> => ({
					colId: field,
					headerName: {
						value: t`Value`,
						slack: t`Slack`,
						dual: t`Dual`,
						binding: t`Binding`,
					}[field],
					exportHeader: field,
					valueGetter: ({ data }) => {
						const result = data?.result;
						if (field === "binding" && result?.kind === "cells") {
							const binds = i18n.number(result.binds);
							const of = i18n.number(result.cells.length);
							return t`${binds} of ${of}`;
						}
						const figure = sortValue(result, field);
						if (typeof figure !== "boolean") return figure;
						return figure ? t`Yes` : t`No`;
					},
					cellRenderer: (props: DataGridCellProps<GridRow>) => (
						<ResultCellFigure {...props} field={field} />
					),
					exportValue: (row) =>
						isConstraint(row) && row.result?.kind !== "one"
							? null
							: exported(figureOf(row, field)),
					...(field === "binding" && {
						comparator: (_a, _b, nodeA, nodeB) =>
							byBinding(nodeA.data?.result, nodeB.data?.result),
					}),
					equals: () => false,
					filter: field === "binding" ? "text" : "number",
					numeric: field !== "binding",
					initialWidth: 130,
					minWidth: 110,
					cellClass: "text-foreground-secondary",
					onOpen: (row) => {
						if (row.line === undefined) {
							if (row.result?.kind === "cells") opening.toggle(row.key);
						} else if (!("cell" in row.line)) opening.all(row.line.of);
					},
				}),
			),
		],
		[t, i18n, editable, opening, openPanel],
	);
	const byKey = new Map(rows.map((row) => [tickId(row), row]));
	// Name and Description are written over a range, each name checked as its own cell
	// checks it and against the others written with it; an expression only in the panel.
	// `report` hears what was stored, once it is: a replay over another tab's draft can
	// refuse a rename there.
	const writeCells = (
		cells: readonly { rowId: string; colId: string; text: string }[],
		report: (written: Written) => void,
	): { rowId: string; colId: string }[] => {
		const written: { rowId: string; colId: string }[] = [];
		const skipped: SkippedCells[] = [];
		const descriptions: { row: DraftRow; text: string }[] = [];
		const renames: { row: DraftRow; to: string }[] = [];
		const claimed: string[] = [];
		const skip = (row: DraftRow, reason: string, into = skipped) => {
			const held = into.find(
				(each) => each.key === tickId(row) && each.reason === reason,
			);
			if (held !== undefined) held.cells += 1;
			else
				into.push({
					key: tickId(row),
					name: asText(row.body.name),
					reason,
					cells: 1,
				});
		};
		for (const each of cells) {
			const row = byKey.get(each.rowId);
			if (row === undefined) continue;
			if (isDeleted(row)) {
				skip(row, t`Deleted`);
				continue;
			}
			if (each.colId === "description") {
				const problem = descriptionProblem(each.text);
				if (problem !== undefined) {
					skip(row, problem);
					continue;
				}
				written.push({ rowId: each.rowId, colId: each.colId });
				if (!sameDescription(each.text, row.body.description))
					descriptions.push({ row, text: each.text });
				continue;
			}
			if (RESULT_FIELDS.some((field) => field === each.colId)) {
				const field = each.colId;
				skip(row, t`${field} is read-only`);
				continue;
			}
			if (each.colId !== "name") {
				skip(row, t`expression is written in its panel`);
				continue;
			}
			const to = trimName(each.text);
			const own = asText(row.body.name);
			const held = constraintNameTaken(to, own, [
				...namesTaken(rows, row),
				...claimed,
			]);
			const problem =
				constraintNameProblem(each.text) ??
				(held === undefined ? undefined : t`${held} is already in use.`);
			if (problem !== undefined) {
				skip(row, problem);
				continue;
			}
			written.push({ rowId: each.rowId, colId: each.colId });
			claimed.push(to);
			if (to !== own) renames.push({ row, to });
		}
		const count = descriptions.length + renames.length;
		if (count === 0) {
			report({ count: 0, skipped, step: undefined });
			return written;
		}
		// What the last replay did with each cell: refused it, with why, or changed it.
		let refusedRows: DraftRow[] = [];
		let changed = 0;
		let changedCells: { row: DraftRow; field: string }[] = [];
		const step = write(
			(part, refuse) => {
				refusedRows = [];
				changed = 0;
				const each = (row: DraftRow) => (why: string) => {
					refusedRows.push(row);
					refuse(why);
				};
				changedCells = [];
				const counted = (
					before: Draft,
					after: Draft,
					cell: { row: DraftRow; field: string },
				) => {
					if (after !== before) {
						changed += 1;
						changedCells.push(cell);
					}
					return after;
				};
				const described = descriptions.reduce(
					(next, { row, text }) =>
						counted(
							next,
							editConstraint(
								next,
								row,
								{ description: text },
								undefined,
								undefined,
								each(row),
							),
							{ row, field: "description" },
						),
					part,
				);
				return renames.reduce(
					(next, { row, to }) =>
						counted(
							next,
							editConstraint(next, row, {}, to, takenIn(row), each(row)),
							{ row, field: "name" },
						),
					described,
				);
			},
			false,
			(refused) => {
				const later = [...skipped];
				refused.forEach((why, at) => {
					const row = refusedRows[at];
					if (row !== undefined) skip(row, why, later);
				});
				settled(changedCells);
				report({
					count: changed,
					skipped: later,
					step: changed === 0 ? undefined : step,
				});
			},
		);
		return written;
	};
	const announce = (
		title: string,
		{ count, skipped, step }: Written,
		note?: string,
	) => {
		if (count === 0) {
			if (skipped.length > 0)
				toast.add({
					title: notWritten(skipped),
					description: (
						<>
							<SkippedList skipped={skipped} />
							{note !== undefined && <p>{note}</p>}
						</>
					),
					type: "warning",
				});
			else if (note !== undefined) toast.add({ title: note, type: "warning" });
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
			...(step !== undefined && {
				actionProps: {
					children: t`Undo`,
					onClick: () => {
						toast.close(id);
						useDraftUndo.getState().undoStep(project, name, step);
					},
				},
			}),
		});
		if (step !== undefined) {
			const stop = watchStep(project, name, step, () => toast.close(id));
			toast.update(id, { onClose: stop });
		}
	};
	// As the component grid's: a clear speaks only of the cells it left.
	const warnSkipped = ({ skipped, count }: Written) => {
		if (skipped.length === 0) return;
		toast.add({
			title: notWritten(skipped),
			description: <SkippedList skipped={skipped} limited={count > 0} />,
			type: "warning",
		});
	};
	const allCells = ({ rowIds, colIds }: CellRange, text: string) =>
		rowIds.flatMap((rowId) => colIds.map((colId) => ({ rowId, colId, text })));
	const onPaste = (cells: PastedCell[], dropped: number) => {
		const written = writeCells(
			cells.map((each) => ({ ...each, text: unguardFormula(each.text) })),
			(result) =>
				announce(
					plural(result.count, {
						one: "Pasted into # cell",
						other: "Pasted into # cells",
					}),
					result,
					dropped > 0
						? plural(dropped, {
								one: "# pasted cell past the grid's edge left out.",
								other: "# pasted cells past the grid's edge left out.",
							})
						: undefined,
				),
		);
		return { cells: written, wrote: written.length > 0 };
	};
	const setCells = (range: CellRange, text: string) => {
		writeCells(allCells(range, text), warnSkipped);
	};
	const clear = (range: CellRange) => setCells(range, "");
	const fillDown = (range: CellRange) => {
		const [first, ...below] = range.rowIds;
		const top = byKey.get(first ?? "");
		if (top === undefined || below.length === 0) return;
		writeCells(
			range.colIds.flatMap((colId) =>
				below.map((rowId) => ({
					rowId,
					colId,
					text: asText(top.body[colId]),
				})),
			),
			(result) =>
				announce(
					plural(result.count, {
						one: "Filled # cell",
						other: "Filled # cells",
					}),
					result,
				),
		);
	};
	const tickedKeys = useMemo(() => {
		const wanted = new Set(ticked);
		return rows.filter((row) => wanted.has(tickId(row))).map(tickId);
	}, [rows, ticked]);
	// The ticked rows the grid shows: what the selection bar and the menu's Delete take.
	const tickedRows = useMemo(() => {
		const shown = new Set(shownTicked);
		return rows.filter((row) => shown.has(tickId(row)) && !isDeleted(row));
	}, [rows, shownTicked]);
	const menuItems = (range: CellRange): DataGridMenuItem[][] => {
		const only =
			range.rowIds.length === 1 ? byKey.get(range.rowIds[0] ?? "") : undefined;
		const reverted = range.rowIds.flatMap((key) => {
			const row = byKey.get(key);
			return row?.status !== "updated"
				? []
				: row.changed
						.filter((field) => range.colIds.includes(field))
						.map((field) => ({ row, field }));
		});
		const deleting =
			ticked.length > 0
				? tickedRows
				: range.rowIds.flatMap((key) => {
						const row = byKey.get(key);
						return row === undefined || isDeleted(row) ? [] : [row];
					});
		return [
			...(only === undefined
				? []
				: isDeleted(only)
					? [
							[
								{
									label: t`Restore row`,
									onSelect: () =>
										void write((part) => restoreConstraint(part, only)),
								},
							],
						]
					: [
							[
								{ label: t`Edit…`, onSelect: () => openRow("edit", only) },
								{ label: t`Duplicate…`, onSelect: () => openRow("add", only) },
							],
						]),
			[
				...(reverted.length === 0
					? []
					: [
							{
								label: plural(reverted.length, {
									one: "Revert # cell",
									other: "Revert # cells",
								}),
								onSelect: () =>
									void write(
										(part) => revertConstraintCells(part, reverted),
										false,
										landed(() => {}, reverted),
									),
							},
						]),
				...(deleting.length === 0
					? []
					: [
							{
								label: plural(deleting.length, {
									one: "Delete # custom constraint",
									other: "Delete # custom constraints",
								}),
								variant: "destructive" as const,
								onSelect: () => remove(deleting),
							},
						]),
			],
		];
	};
	const exportCsv = () =>
		exportShown(grid.current, {
			type: CUSTOM_CONSTRAINTS,
			allColumns: true,
			shown: view?.count ?? live.length,
			total: live.length,
			narrowed: view?.filtered ?? false,
			lower,
			i18n,
			sent: { what: "constraints" },
		});
	const close = () => {
		const back = opened?.key ?? (opened?.source && tickId(opened.source));
		// A focus request for a row a filter hides would wait, and take focus when it shows.
		if (back !== undefined && byKey.has(back) && grid.current?.isShown(back))
			setFocus({ rowId: back, colId: "expression" });
		else if (grid.current?.hasShownRows()) grid.current.focus();
		else if (opener.current instanceof HTMLElement) opener.current.focus();
		setOpened(undefined);
	};
	// Once the Apply is stored, onto the row it wrote, the filter cleared so it shows;
	// a refused one says why and leaves focus where Close put it.
	// Not once the person has edited the filter, even back to what it was, or opened a
	// panel since the Apply.
	const applied = (
		said: (refused: string[]) => void,
		rowId: string,
		colId: string,
	) => {
		const moved = moves.current;
		return (refused: string[]) => {
			said(refused);
			if (refused.length > 0 || moves.current !== moved) return;
			setQuickFilter("");
			setFocus({ rowId, colId });
		};
	};
	// A stale draft can add a name the current version has since taken; the check takes
	// each name once, the first, and Re-apply settles the clash. Built only for a panel.
	const checked = opened === undefined ? [] : firstOfEachName(live);
	const checkList = checked.map(rowConstraint);
	const panel = (():
		| {
				constraint: Constraint;
				editing?: ConstraintPanelEditing;
				because?: string;
		  }
		| undefined => {
		if (opened === undefined) return undefined;
		if (opened.mode === "add") {
			const source = opened.source;
			const taken = namesTaken(rows);
			const constraint: Constraint =
				source === undefined
					? { name: "", expression: "" }
					: {
							name: copyName(asText(source.body.name), taken),
							expression: asText(source.body.expression),
							...(typeof source.body.description === "string"
								? { description: source.body.description }
								: {}),
						};
			return {
				constraint,
				...(editable && {
					editing: {
						kind: "add",
						list: checkList,
						at: checkList.length,
						taken,
						draft,
						onApply: (added) => {
							const id = crypto.randomUUID();
							write(
								(part, refuse) =>
									addConstraint(part, added, id, takenIn()(part), refuse),
								true,
								applied(told(added, true), id, "name"),
							);
						},
					},
				}),
			};
		}
		if (shownRow === undefined) return undefined;
		const constraint = rowConstraint(shownRow);
		const blocked = clashOf(part, shownRow);
		if (blocked !== undefined) return { constraint, because: blocked };
		if (opened.mode === "read" || !editable || isDeleted(shownRow))
			return { constraint };
		const row = shownRow;
		const at = checked.indexOf(row);
		return {
			constraint,
			editing: {
				kind: "edit",
				list: checkList,
				at: at === -1 ? checkList.length : at,
				taken: namesTaken(rows, row),
				draft,
				onApply: (_, changed) => {
					write(
						(part, refuse) =>
							editConstraint(
								part,
								row,
								{
									...(changed.expression !== undefined && {
										expression: changed.expression,
									}),
									...(changed.description !== undefined && {
										description: changed.description,
									}),
								},
								changed.name,
								takenIn(row),
								refuse,
							),
						true,
						applied(
							landed(
								told(row),
								Object.keys(changed).map((field) => ({ row, field })),
							),
							tickId(row),
							"expression",
						),
					);
				},
			},
		};
	})();
	const {
		full,
		setFull,
		ref: fullView,
		region,
	} = useFullView(t`Custom constraints`);
	const addButton = (
		<Button
			variant="outline"
			disabled={network.data === undefined}
			onClick={() => openPanel({ mode: "add" })}
			title={t`Add constraint`}
			className={ADD_OUTLINE}
		>
			<PlusIcon />
			<span className="@max-3xl/toolbar:sr-only">{t`Add constraint`}</span>
		</Button>
	);

	return (
		<div {...region}>
			<PopupContainer value={full ? fullView : undefined}>
				<GridBesidePanel
					panelKey="component"
					initial={360}
					grid={
						<TypeCard
							aria-labelledby={title}
							aria-busy={network.data === undefined && !network.isError}
							className={cn(editable && tickedRows.length > 0 && "pb-20")}
						>
							<TypeCardHeader
								titleId={title}
								project={project}
								name={name}
								version={version}
								type={CUSTOM_CONSTRAINTS}
								declared={types.data?.items ?? []}
								counts={network.data?.component_counts ?? {}}
								quickFilter={quickFilter}
								onQuickFilterChange={changeFilter}
								listCovered={full}
								filterEnd={
									version === undefined &&
									(changedCount > 0 || changedOnly) && (
										<ChangedFilter count={changedCount} pressed={changedOnly} />
									)
								}
							>
								<FullViewButton full={full} onToggle={() => setFull(!full)} />
								<span
									aria-hidden
									className="h-5 w-px bg-border @max-sm/toolbar:hidden"
								/>
								<Button
									variant="ghost"
									disabled={network.data === undefined || resultsLoading}
									onClick={exportCsv}
									title={t`Export`}
									className="@max-sm/toolbar:px-1.5"
								>
									<Download />
									<span className="@max-3xl/toolbar:sr-only">{t`Export`}</span>
								</Button>
								{version === undefined && addButton}
							</TypeCardHeader>
							{network.data !== undefined && (
								<ResultsBanner
									project={project}
									name={name}
									type={CUSTOM_CONSTRAINTS}
									current={network.data.version_id}
									status={network.data.status}
								/>
							)}
							{failure !== undefined && (
								<p
									role="alert"
									className="shrink-0 border-b px-4 py-2 text-sm text-destructive"
								>
									{failure.detail === undefined
										? t`Results could not be read.`
										: t`Results could not be read. ${failure.detail}`}
								</p>
							)}
							{network.data === undefined && network.isError ? (
								<ReadFailed
									title={t`Custom constraints could not be read`}
									error={network.error}
									onRetry={() => void network.refetch()}
									className="items-center p-10 text-center"
								/>
							) : network.data === undefined ? (
								<TypeCardSkeleton />
							) : (
								<RefusalsContext value={refusals}>
									<EditingContext value={editing}>
										<SetCellsContext value={editable ? setCells : undefined}>
											<OpeningContext value={opening}>
												<DataGrid<GridRow>
													ref={grid}
													aria-label={t`Custom constraints`}
													look="sheet"
													framed={false}
													columns={columns}
													rows={gridRows}
													rowId={tickId}
													rowClasses={ROW_CLASSES}
													uncounted={uncounted}
													quickFilter={quickFilter}
													onShownChange={onShownChange}
													focusCell={focusCell}
													onFocusCellUsed={() => {
														if (target === undefined) setFocus(undefined);
														else useSaveVersion.getState().consumeFocus();
													}}
													cellRange
													{...(editable && {
														onSelectionChange: (chosen: GridRow[]) =>
															setTicked(chosen.map(tickId)),
														detailRow: isLine,
														onShownSelectionChange: (shown: GridRow[]) =>
															setShownTicked(shown.map(tickId)),
														selected: tickedKeys,
														onCellRangeClear: clear,
														onCellRangeFillDown: fillDown,
														onPaste,
														menuItems,
													})}
													noRows={editable ? undefined : null}
													foot={
														editable ? (
															<AddRow
																label={t`Add a constraint`}
																onAdd={() => openPanel({ mode: "add" })}
															/>
														) : undefined
													}
												/>
											</OpeningContext>
										</SetCellsContext>
									</EditingContext>
								</RefusalsContext>
							)}
							{editable && (
								<SelectionBar
									count={tickedRows.length}
									onClear={() => {
										setTicked(NO_KEYS);
										grid.current?.focus();
									}}
								>
									<SelectionBarAction
										variant="destructive"
										onClick={() => remove(tickedRows)}
									>
										<Trash2Icon />
										{t`Delete`}
									</SelectionBarAction>
								</SelectionBar>
							)}
						</TypeCard>
					}
					panel={
						panel !== undefined &&
						network.data !== undefined && (
							<Card
								aria-labelledby={panelHeading}
								className="max-h-1/2 min-h-0 w-full shrink-0 md:max-h-none"
								onKeyDown={(event) => {
									if (event.key !== "Escape" || event.defaultPrevented) return;
									event.preventDefault();
									close();
								}}
							>
								<ConstraintPanel
									key={`${opened?.mode}/${opened?.key ?? opened?.source?.key ?? ""}`}
									network={network.data}
									constraint={panel.constraint}
									headingId={panelHeading}
									onClose={close}
									{...(panel.editing && { editing: panel.editing })}
									{...(panel.because !== undefined && {
										readOnlyBecause: panel.because,
									})}
								/>
							</Card>
						)
					}
				/>
			</PopupContainer>
		</div>
	);
}
