import type { I18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type ReactNode,
	type Ref,
	use,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridColumnGroup,
	type DataGridHandle,
	type DataGridProps,
} from "@/components/data-grid";
import { BoolEditor } from "@/features/components/bool-editor";
import { GREY_BAND, GROUP_BANDS } from "@/features/components/constants";
import { FieldEditor } from "@/features/components/field-editor";
import { NameEditor } from "@/features/components/name-editor";
import {
	type EditScope,
	EditScopeContext,
} from "@/features/components/use-edit-scope";
import { useGroupLabels } from "@/features/components/use-group-labels";
import {
	isSet,
	type OutputValues,
	stepsOf,
	type TypeSeries,
} from "@/features/components/utils";
import type { DraftRow } from "@/features/drafts/draft";
import {
	type BatchRefusal,
	shownOrEmpty,
	shownValue,
} from "@/features/drafts/utils";
import { cn } from "@/lib/utils";
import { LockIcon, Undo2Icon } from "@/ui/icons";

export interface ComponentGridProps
	extends Pick<
		DataGridProps<DraftRow>,
		"selectOnArrival" | "scrollTo" | "onScrolledTo" | "compact" | "rowClasses"
	> {
	label: string;
	fields: readonly FieldDescription[];
	visible: ReadonlySet<string>;
	rows: DraftRow[];
	series: TypeSeries;
	outputs?: OutputValues;
	quickFilter?: string;
	rowFilter?: (row: DraftRow) => boolean;
	noRows: ReactNode;
	onShownChange?: (count: number, filtered: boolean) => void;
	editing?: EditScope;
	refusals?: readonly BatchRefusal[];
	focusCell?: { rowId: string; colId: string };
	onFocusCellUsed?: () => void;
	identity?: DataGridColumn<DraftRow>[];
	ref?: Ref<DataGridHandle>;
}

const NO_REFUSALS: readonly BatchRefusal[] = [];

const refusalAt = (
	refusals: readonly BatchRefusal[],
	row: string,
	field: string,
) =>
	refusals.find(
		(each) => each.entry.name === row && (each.field ?? "name") === field,
	);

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

const NO_OUTPUTS: OutputValues = {};

const isNumeric = (field: FieldDescription) =>
	field.value_type === "float" || field.value_type === "int";

const rowId = (row: DraftRow) => row.key;

const NO_SERIES: TypeSeries = {};

type Words = {
	series: (steps: number) => string;
};

type Shown =
	| { kind: "series"; text: string }
	| { kind: "value" | "default"; text: string; value: unknown }
	| { kind: "none" };

function hasNoValue(field: FieldDescription, value: unknown) {
	if (value === null || value === undefined) return true;
	return isNumeric(field)
		? value === "NaN" || (typeof value === "number" && Number.isNaN(value))
		: value === "";
}

function shownOf(
	field: FieldDescription,
	row: ComponentBody,
	key: string,
	series: TypeSeries,
	i18n: I18n,
	words: Words,
): Shown {
	const steps = stepsOf(series, field.name, key);
	if (steps !== undefined) return { kind: "series", text: words.series(steps) };
	const own = isSet(row, field.name);
	const value = own ? row[field.name] : field.default;
	if (hasNoValue(field, value)) return { kind: "none" };
	return {
		kind: own ? "value" : "default",
		text: shownValue(i18n, value),
		value,
	};
}

function exportValue(
	field: FieldDescription,
	row: ComponentBody,
	key: string,
	series: TypeSeries,
) {
	const steps = stepsOf(series, field.name, key);
	if (steps !== undefined) return `series · ${steps}`;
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

function columnWidth(field: FieldDescription, series: TypeSeries): number {
	return Math.max(
		headerWidth(field),
		Object.hasOwn(series, field.name) ? 190 : 136,
	);
}

function headerWidth(field: FieldDescription): number {
	return (field.name.length + (field.unit?.length ?? 0)) * 7.5 + 72;
}

function DraftMark({ label }: { label: string }) {
	return (
		<>
			<span
				aria-hidden
				data-drafted=""
				className="pointer-events-none absolute end-0 top-0 size-0 border-s-7 border-t-7 border-s-transparent border-t-draft-mark"
			/>
			<span className="sr-only">{label}</span>
		</>
	);
}

function DraftedCell({
	row,
	field,
	label,
	numeric,
	saved,
	children,
}: {
	row: DraftRow;
	field: string;
	label: string;
	numeric: boolean;
	saved: string;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const editing = use(EditScopeContext);
	const component = row.key;
	return (
		<span
			title={saved}
			className={cn(
				"group/cell flex w-full items-center gap-1",
				numeric && "justify-end",
			)}
		>
			<DraftMark label={t`Edited in your draft`} />
			{editing !== undefined &&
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

function editableIn(field: FieldDescription, series: TypeSeries) {
	return (row: DraftRow) => {
		const value = row.body[field.name];
		return (
			!field.is_output &&
			row.status !== "deleted" &&
			stepsOf(series, field.name, row.key) === undefined &&
			(typeof value !== "object" || value === null)
		);
	};
}

export function ComponentGrid({
	label,
	fields,
	visible,
	rows,
	series,
	outputs = NO_OUTPUTS,
	quickFilter,
	rowFilter,
	noRows,
	onShownChange,
	editing,
	refusals = NO_REFUSALS,
	focusCell,
	onFocusCellUsed,
	identity,
	ref,
	...grid
}: ComponentGridProps) {
	const { t, i18n } = useLingui();
	const labels = useGroupLabels();
	const shownFields = useMemo(
		() =>
			fields.map((each) =>
				each.is_output ? { ...each, default: null } : each,
			),
		[fields],
	);
	const shownRows = useMemo(
		() =>
			rows.map((row) =>
				outputs[row.key] === undefined
					? row
					: { ...row, body: { ...row.body, ...outputs[row.key] } },
			),
		[rows, outputs],
	);
	const scope = useRef(editing);
	useLayoutEffect(() => {
		scope.current = editing;
	}, [editing]);
	const [lastScope, setLastScope] = useState(editing);
	if (editing !== undefined && editing !== lastScope) setLastScope(editing);
	const inertScope = useMemo(
		() =>
			lastScope && {
				...lastScope,
				edit: () => {},
				revert: () => {},
				revertible: () => false,
				rename: undefined,
				retry: () => {},
			},
		[lastScope],
	);
	const editorScope = editing ?? inertScope;
	const editable = editorScope !== undefined;
	const columns = useMemo(() => {
		const words: Words = {
			series: (steps) =>
				plural(steps, { one: "Series · # step", other: "Series · # steps" }),
		};
		const seriesOf = (field: FieldDescription, row: DraftRow) =>
			field.is_output && row.status !== undefined ? NO_SERIES : series;
		const shown = (field: FieldDescription, row: DraftRow | undefined) =>
			row === undefined
				? ({ kind: "none" } as const)
				: shownOf(field, row.body, row.key, seriesOf(field, row), i18n, words);
		const savedText = (field: FieldDescription, row: DraftRow) => {
			const text = shownOrEmpty(i18n, row.saved?.[field.name]);
			return t`Draft · saved value ${text}`;
		};
		const fieldColumn = (field: FieldDescription): DataGridColumn<DraftRow> => {
			const canEdit = editableIn(field, series);
			const isBool = field.value_type === "bool" && field.references === null;
			return {
				colId: field.name,
				headerName: field.name,
				headerHint: field.display_name,
				...(field.unit === null ? {} : { headerUnit: field.unit }),
				valueGetter: ({ data }) => {
					const cell = shown(field, data);
					if (cell.kind === "none" || cell.kind === "series") return null;
					if (isNumeric(field)) {
						if (typeof cell.value === "number") return cell.value;
						return cell.value === "Infinity" || cell.value === "-Infinity"
							? Number(cell.value)
							: null;
					}
					return cell.text;
				},
				getQuickFilterText: ({ data }) => {
					const cell = shown(field, data);
					if (cell.kind === "none") return "";
					return cell.kind !== "series" && typeof cell.value === "number"
						? `${cell.text} ${cell.value}`
						: cell.text;
				},
				cellRenderer: ({ data }: DataGridCellProps<DraftRow>) => {
					if (data === undefined) return null;
					const cell = shown(field, data);
					const changed = data.changed.includes(field.name);
					const plain =
						cell.kind === "none" ? (
							<span className="text-foreground-faint">—</span>
						) : (
							<span
								className={cn(
									"min-w-0 truncate",
									cell.kind === "series" && "text-foreground-secondary",
									cell.kind === "default" && "text-foreground-faint italic",
								)}
							>
								{cell.text}
							</span>
						);
					const value = (
						<Refused
							refusals={refusals}
							row={data.key}
							field={field.name}
							numeric={isNumeric(field)}
						>
							{plain}
						</Refused>
					);
					return changed ? (
						<DraftedCell
							row={data}
							field={field.name}
							label={field.display_name}
							numeric={isNumeric(field)}
							saved={savedText(field, data)}
						>
							{value}
						</DraftedCell>
					) : (
						value
					);
				},
				exportValue: (row) =>
					exportValue(field, row.body, row.key, seriesOf(field, row)),
				equals: () => false,
				filter: isNumeric(field) ? "number" : "text",
				numeric: isNumeric(field),
				hide: !visible.has(field.name),
				initialWidth: columnWidth(field, series),
				minWidth: headerWidth(field),
				...(field.is_output && { cellClass: "text-foreground-secondary" }),
				...(editable && {
					editable: (row: DraftRow) =>
						scope.current !== undefined && canEdit(row),
					editor: isBool ? BoolEditor : FieldEditor,
					onClear: (row: DraftRow) => {
						const edit = scope.current?.edit;
						if (edit === undefined) return false;
						if (canEdit(row) && field.required !== true) {
							edit(row, field.name, null);
						}
						return true;
					},
				}),
				...(editable &&
					isBool && {
						onSpace: (row: DraftRow) => {
							const edit = scope.current?.edit;
							if (edit === undefined || !canEdit(row)) return false;
							const value = isSet(row.body, field.name)
								? row.body[field.name]
								: field.default;
							edit(row, field.name, value !== true);
							return true;
						},
					}),
			};
		};
		const groups: DataGridColumnGroup<DraftRow>[] = [];
		for (const field of shownFields) {
			const key = field.group ?? "other";
			const last = groups.at(-1);
			if (last?.groupId === key) last.children.push(fieldColumn(field));
			else {
				groups.push({
					groupId: key,
					headerName: labels[key],
					band: (field.group && GROUP_BANDS[field.group]) ?? GREY_BAND,
					children: [fieldColumn(field)],
				});
			}
		}
		return [
			{
				groupId: "identity",
				headerName: t`Identity`,
				band: GREY_BAND,
				muted: true,
				children: identity ?? [
					{
						colId: "name",
						headerName: "name",
						valueGetter: ({ data }) => data?.body.name,
						cellRenderer: ({ data }: DataGridCellProps<DraftRow>) => {
							if (data === undefined) return null;
							const savedName = data.saved?.name ?? data.key;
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
									<span
										title={
											refusalAt(refusals, data.key, "name") === undefined
												? data.body.name
												: undefined
										}
										className="block truncate"
									>
										{data.status === "created" && (
											<DraftMark label={t`Added in your draft`} />
										)}
										{data.body.name}
									</span>
								</Refused>
							);
						},
						exportValue: (row) => row.body.name,
						headerEnd: (
							<LockIcon
								role="img"
								aria-label={t`Every component needs a name`}
								className="size-3 shrink-0 text-foreground-faint"
							/>
						),
						pinned: "left",
						filter: "text",
						initialWidth: 170,
						minWidth: 160,
						cellClass: "font-medium",
						...(editable && {
							editable: (row: DraftRow) =>
								row.status !== "deleted" && scope.current?.rename !== undefined,
							editor: NameEditor,
							onClear: () => scope.current !== undefined,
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
		labels,
		identity,
		t,
		i18n,
		editable,
		refusals,
	]);

	return (
		<EditScopeContext value={editorScope}>
			<DataGrid<DraftRow>
				{...grid}
				ref={ref}
				aria-label={label}
				look="sheet"
				fitContent
				framed={false}
				columns={columns}
				rows={shownRows}
				rowId={rowId}
				quickFilter={quickFilter}
				rowFilter={rowFilter}
				onShownChange={onShownChange}
				noRows={noRows}
				focusCell={focusCell}
				onFocusCellUsed={onFocusCellUsed}
			/>
		</EditScopeContext>
	);
}
