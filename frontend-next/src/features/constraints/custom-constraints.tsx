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
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { DraftMark } from "@/features/components/draft-mark";
import { RowMenu, type RowMenuActions } from "@/features/components/row-menu";
import { TextCellEditor } from "@/features/components/text-cell-editor";
import {
	TypeCard,
	TypeCardHeader,
	TypeCardSkeleton,
} from "@/features/components/type-card";
import {
	notWritten,
	SkippedList,
} from "@/features/components/use-range-writes";
import {
	exportShown,
	type SkippedCells,
	tickId,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import {
	addConstraint,
	constraintNameProblem,
	constraintNameTaken,
	constraintRows,
	constraintsAfter,
	copyName,
	deleteConstraints,
	editConstraint,
	namesTaken,
	restoreConstraint,
	revertConstraintCells,
	revertConstraintField,
	sameDescription,
} from "@/features/constraints/constraint-draft";
import {
	ConstraintPanel,
	type ConstraintPanelEditing,
} from "@/features/constraints/constraint-panel";
import { type Draft, type DraftRow, toBatch } from "@/features/drafts/draft";
import { componentPart, constraintPart } from "@/features/drafts/record";
import { updateConstraints } from "@/features/drafts/store";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useDraftUndo, watchStep } from "@/features/drafts/use-draft-undo";
import { ExpressionText } from "@/features/expressions/expression-text";
import { nameInUse } from "@/features/forms/names";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { unguardFormula } from "@/lib/formula-guard";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	CopyIcon,
	Download,
	PlusIcon,
	Trash2Icon,
	Undo2Icon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const NONE: Constraint[] = [];
const NO_KEYS: readonly string[] = [];
const rowId = (row: DraftRow) => row.key;
const isDeleted = (row: DraftRow) => row.status === "deleted";
const ROW_CLASSES = { "opacity-50": isDeleted };

// What a cell writes through; absent on an earlier version.
interface Editing {
	rename: (row: DraftRow, to: string) => void;
	describe: (row: DraftRow, text: string) => void;
	revert: (row: DraftRow, field: string) => void;
	taken: (row: DraftRow) => readonly string[];
}

const EditingContext = createContext<Editing | undefined>(undefined);

interface Written {
	written: { rowId: string; colId: string }[];
	count: number;
	skipped: SkippedCells[];
	// The write's Undo step; none when it wrote nothing.
	step: number | undefined;
}

function Key({ name }: { name: string }) {
	return (
		<span className="font-mono text-xs font-normal text-foreground-faint">
			{name}
		</span>
	);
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

function NameCell({
	data,
	menu,
}: DataGridCellProps<DraftRow> & { menu: ReactNode }) {
	const { t } = useLingui();
	if (data === undefined) return null;
	const name = asText(data.body.name);
	return (
		<span className="flex w-full min-w-0 items-center gap-1">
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
			{menu}
		</span>
	);
}

function ExpressionCell({ data }: DataGridCellProps<DraftRow>) {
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

function DescriptionCell({ data }: DataGridCellProps<DraftRow>) {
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

function NameEditor({
	row,
	close,
	cell,
	typed,
}: DataGridEditorProps<DraftRow>) {
	const { t } = useLingui();
	const editing = use(EditingContext);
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
					? { value: text.trim() }
					: { error: problem };
			}}
			onCommit={(name) => editing?.rename(row, name)}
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
}: DataGridEditorProps<DraftRow>) {
	const { t } = useLingui();
	const editing = use(EditingContext);
	return (
		<TextCellEditor<string>
			label={t`Description of ${row.key}`}
			initial={asText(row.body.description)}
			typed={typed}
			cell={cell}
			check={(text) => ({ value: text })}
			onCommit={(text) => editing?.describe(row, text)}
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
	const after = useMemo(() => constraintsAfter(part, saved), [part, saved]);
	const write = useCallback(
		(edit: (part: Draft) => Draft, keepEmptied = false) => {
			if (base === undefined) return undefined;
			return useDraftUndo
				.getState()
				.undoable(
					project,
					name,
					() => updateConstraints(project, name, base, edit),
					keepEmptied,
				);
		},
		[base, project, name],
	);
	const editable = base !== undefined;
	const live = rows.filter((row) => !isDeleted(row));
	const rowOf = (key: string | undefined) =>
		key === undefined ? undefined : rows.find((row) => row.key === key);
	const shownRow = rowOf(opened?.key);
	// The names another row holds where the edit lands, which may be another tab's draft.
	const takenIn = useCallback(
		(row: DraftRow) => (next: Draft) =>
			namesTaken(constraintRows(next, saved)).filter(
				(each) =>
					each !== row.body.name && each !== (row.saved?.name ?? row.key),
			),
		[saved],
	);
	const editing = useMemo(
		(): Editing | undefined =>
			editable
				? {
						rename: (row, to) =>
							void write((part) =>
								editConstraint(part, row, {}, to, takenIn(row)),
							),
						describe: (row, text) =>
							void write((part) =>
								editConstraint(part, row, { description: text }),
							),
						revert: (row, field) =>
							void write((part) => revertConstraintField(part, row, field)),
						taken: (row) => namesTaken(rows, row),
					}
				: undefined,
		[editable, write, rows, takenIn],
	);
	const openRow = (mode: Opened["mode"], row: DraftRow) =>
		setOpened(mode === "add" ? { mode, source: row } : { mode, key: row.key });
	const remove = (chosen: readonly DraftRow[]) => {
		write((part) => deleteConstraints(part, chosen), true);
		setTicked(NO_KEYS);
	};
	const actions = useRef<RowMenuActions | undefined>(undefined);
	useLayoutEffect(() => {
		actions.current = editable
			? {
					onEdit: (row) => openRow("edit", row),
					onDuplicate: (row) => openRow("add", row),
					onDelete: (row) => remove([row]),
					onRestore: (row) =>
						void write((part) => restoreConstraint(part, row)),
				}
			: undefined;
	});
	const lower = t({
		message: "custom constraints",
		context: "inside a sentence",
	});
	const columns = useMemo(
		(): DataGridColumn<DraftRow>[] => [
			{
				colId: "name",
				headerName: t`Name`,
				headerEnd: <Key name="name" />,
				exportHeader: "name",
				valueGetter: ({ data }) => data?.body.name,
				cellRenderer: (props: DataGridCellProps<DraftRow>) => (
					<NameCell
						{...props}
						menu={
							editable &&
							props.data !== undefined && (
								<RowMenu row={props.data} actions={actions} />
							)
						}
					/>
				),
				equals: () => false,
				filter: "text",
				pinned: "left",
				initialWidth: 200,
				minWidth: 160,
				cellClass: "font-medium",
				...(editable && {
					editable: (row: DraftRow) => !isDeleted(row),
					editor: NameEditor,
				}),
			},
			{
				colId: "expression",
				headerName: t`Expression`,
				headerEnd: <Key name="expression" />,
				exportHeader: "expression",
				valueGetter: ({ data }) => data?.body.expression,
				cellRenderer: ExpressionCell,
				equals: () => false,
				filter: "text",
				flex: 2,
				minWidth: 240,
				onOpen: (row) =>
					setOpened({
						mode: editable && !isDeleted(row) ? "edit" : "read",
						key: row.key,
					}),
			},
			{
				colId: "description",
				headerName: t`Description`,
				headerEnd: <Key name="description" />,
				exportHeader: "description",
				valueGetter: ({ data }) => asText(data?.body.description),
				cellRenderer: DescriptionCell,
				equals: () => false,
				filter: "text",
				flex: 1,
				minWidth: 200,
				...(editable && {
					editable: (row: DraftRow) => !isDeleted(row),
					editor: DescriptionEditor,
				}),
			},
		],
		[t, editable],
	);
	const byKey = new Map(rows.map((row) => [row.key, row]));
	// Name and Description are written over a range, each name checked as its own cell
	// checks it and against the others written with it; an expression only in the panel.
	const writeCells = (
		cells: readonly { rowId: string; colId: string; text: string }[],
	): Written => {
		const written: { rowId: string; colId: string }[] = [];
		const skipped: SkippedCells[] = [];
		const descriptions: { row: DraftRow; text: string }[] = [];
		const renames: { row: DraftRow; to: string }[] = [];
		const claimed: string[] = [];
		const skip = (row: DraftRow, reason: string) => {
			const held = skipped.find(
				(each) => each.key === row.key && each.reason === reason,
			);
			if (held !== undefined) held.cells += 1;
			else
				skipped.push({
					key: row.key,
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
				written.push({ rowId: each.rowId, colId: each.colId });
				if (!sameDescription(each.text, row.body.description))
					descriptions.push({ row, text: each.text });
				continue;
			}
			if (each.colId !== "name") {
				skip(row, t`expression is written in its panel`);
				continue;
			}
			const to = each.text.trim();
			const own = asText(row.body.name);
			const held = nameInUse(to, [...namesTaken(rows, row), ...claimed]);
			const problem =
				constraintNameProblem(each.text) ??
				(to.toLowerCase() === own.toLowerCase() || held === undefined
					? undefined
					: t`${held} is already in use.`);
			if (problem !== undefined) {
				skip(row, problem);
				continue;
			}
			written.push({ rowId: each.rowId, colId: each.colId });
			claimed.push(to);
			if (to !== own) renames.push({ row, to });
		}
		const count = descriptions.length + renames.length;
		const step =
			count === 0
				? undefined
				: write((part) => {
						const described = descriptions.reduce(
							(next, { row, text }) =>
								editConstraint(next, row, { description: text }),
							part,
						);
						return renames.reduce(
							(next, { row, to }) =>
								editConstraint(next, row, {}, to, takenIn(row)),
							described,
						);
					});
		return { written, count, skipped, step };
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
	const allCells = ({ rowIds, colIds }: CellRange, text: string) =>
		rowIds.flatMap((rowId) => colIds.map((colId) => ({ rowId, colId, text })));
	const onPaste = (cells: PastedCell[], dropped: number) => {
		const result = writeCells(
			cells.map((each) => ({ ...each, text: unguardFormula(each.text) })),
		);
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
		);
		return { cells: result.written, wrote: result.count > 0 };
	};
	const clear = (range: CellRange) => {
		const result = writeCells(allCells(range, ""));
		announce(
			plural(result.count, { one: "Cleared # cell", other: "Cleared # cells" }),
			result,
		);
	};
	const fillDown = (range: CellRange) => {
		const [first, ...below] = range.rowIds;
		const top = byKey.get(first ?? "");
		if (top === undefined || below.length === 0) return;
		const result = writeCells(
			range.colIds.flatMap((colId) =>
				below.map((rowId) => ({
					rowId,
					colId,
					text: asText(top.body[colId]),
				})),
			),
		);
		announce(
			plural(result.count, { one: "Filled # cell", other: "Filled # cells" }),
			result,
		);
	};
	const tickedKeys = useMemo(() => {
		const wanted = new Set(ticked);
		return rows.filter((row) => wanted.has(tickId(row))).map(rowId);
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
			...(only === undefined || isDeleted(only)
				? []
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
									void write((part) => revertConstraintCells(part, reverted)),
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
		});
	const close = () => {
		const back = opened?.key ?? opened?.source?.key;
		// A focus request for a row a filter hides would wait, and take focus when it shows.
		if (back !== undefined && byKey.has(back) && grid.current?.isShown(back))
			setFocus({ rowId: back, colId: "expression" });
		else grid.current?.focus();
		setOpened(undefined);
	};
	const panel = (():
		| {
				constraint: Constraint;
				editing?: ConstraintPanelEditing;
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
						list: after,
						at: after.length,
						taken,
						draft,
						onApply: (added) => {
							write((part) => addConstraint(part, added), true);
							setQuickFilter("");
							setFocus({ rowId: added.name, colId: "name" });
						},
					},
				}),
			};
		}
		if (shownRow === undefined) return undefined;
		const constraint: Constraint = {
			name: asText(shownRow.body.name),
			expression: asText(shownRow.body.expression),
			...(typeof shownRow.body.description === "string"
				? { description: shownRow.body.description }
				: {}),
		};
		if (opened.mode === "read" || !editable || isDeleted(shownRow))
			return { constraint };
		const row = shownRow;
		return {
			constraint,
			editing: {
				kind: "edit",
				list: after,
				at: live.indexOf(row),
				taken: namesTaken(rows, row),
				draft,
				// Only what the panel changed, so an Apply writes no field it left alone.
				onApply: (next) =>
					write(
						(part) =>
							editConstraint(
								part,
								row,
								{
									...(next.expression !== constraint.expression && {
										expression: next.expression,
									}),
									...(!sameDescription(
										next.description,
										constraint.description,
									) && { description: next.description ?? "" }),
								},
								next.name === constraint.name ? undefined : next.name,
								takenIn(row),
							),
						true,
					),
			},
		};
	})();
	const addButton = (
		<Button
			variant="outline"
			disabled={network.data === undefined}
			onClick={() => setOpened({ mode: "add" })}
			className="border-primary/30 text-primary hover:bg-primary/5 hover:text-primary dark:bg-background dark:hover:bg-primary/10"
		>
			<PlusIcon />
			{t`Add constraint`}
		</Button>
	);

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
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
					onQuickFilterChange={setQuickFilter}
				>
					<Button
						variant="ghost"
						disabled={network.data === undefined}
						onClick={exportCsv}
					>
						<Download />
						{t`Export`}
					</Button>
					{version === undefined && addButton}
				</TypeCardHeader>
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
					<EditingContext value={editing}>
						<DataGrid<DraftRow>
							ref={grid}
							aria-label={t`Custom constraints`}
							look="sheet"
							framed={false}
							columns={columns}
							rows={rows}
							rowId={rowId}
							rowClasses={ROW_CLASSES}
							uncounted={isDeleted}
							quickFilter={quickFilter}
							onShownChange={onShownChange}
							focusCell={focus}
							onFocusCellUsed={() => setFocus(undefined)}
							cellRange
							{...(editable && {
								onSelectionChange: (chosen: DraftRow[]) =>
									setTicked(chosen.map(tickId)),
								onShownSelectionChange: (shown: DraftRow[]) =>
									setShownTicked(shown.map(tickId)),
								selected: tickedKeys,
								onCellRangeClear: clear,
								onCellRangeFillDown: fillDown,
								onPaste,
								menuItems,
							})}
							noRows={
								<div className="flex flex-col items-center gap-3 px-6 py-14">
									<p className="text-center font-medium text-foreground">
										{t`No custom constraints`}
									</p>
									{editable && (
										<span style={{ pointerEvents: "auto" }}>{addButton}</span>
									)}
								</div>
							}
						/>
					</EditingContext>
				)}
				{editable && network.data !== undefined && (
					<div className="shrink-0 border-t px-2 py-1">
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setOpened({ mode: "add" })}
							className="text-foreground-secondary"
						>
							<PlusIcon />
							{t`New constraint`}
						</Button>
					</div>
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
							disabled={tickedRows.length !== 1}
							onClick={() => {
								const [only] = tickedRows;
								if (only !== undefined) openRow("add", only);
							}}
						>
							<CopyIcon />
							{t`Duplicate`}
						</SelectionBarAction>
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
			{panel !== undefined && network.data !== undefined && (
				<Card
					aria-labelledby={panelHeading}
					className="max-h-1/2 min-h-0 w-full shrink-0 md:max-h-none md:w-90"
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
					/>
				</Card>
			)}
		</div>
	);
}
