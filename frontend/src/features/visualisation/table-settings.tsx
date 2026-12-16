import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useLingui } from "@lingui/react/macro";
import { namedReferences } from "@tz-ps-conductor/sdk/expressions/names";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useId, useRef, useState } from "react";
import {
	type ColumnChecklistItem,
	ColumnChecklistList,
	ColumnChecklistRow,
	ColumnChecklistSearch,
	columnChecklistMatch,
} from "@/components/column-checklist";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { typeLabel, typeNounOne, typePlural } from "@/features/networks/utils";
import { trackSettled } from "@/features/product-tips/track-settled";
import {
	formulaSettings,
	ROWS_COLUMN,
	storedFilter,
	withColumns,
} from "@/features/visualisation/cards";
import { ChartFilters } from "@/features/visualisation/chart-filters";
import {
	type CustomiseCatalogue,
	CustomiseFormula,
	CustomiseHeader,
	CustomiseSelect,
	type CustomiseTab,
	CustomiseTitle,
} from "@/features/visualisation/customise";
import { unfilterable } from "@/features/visualisation/filters";
import type { Formula, TableCard } from "@/features/visualisation/model";
import {
	authored,
	groupingsOf,
	nameOf,
	readsResults,
	shapeOf,
	unscopedMeasures,
	valueChoices,
	writtenFormula,
} from "@/features/visualisation/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	ArrowDownUp,
	Blocks,
	Columns3,
	GripVerticalIcon,
	PencilIcon,
	Rows3,
} from "@/ui/icons";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import { Switch } from "@/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";

// A table reads at most this many formulas in its one request.
const MOST_COLUMNS = 24;
const FORMULA = "ƒ";
// The Sort by choice for the rows' names, beside the formula columns' indices.
const ROWS = "rows";

export interface TableSettingsProps {
	card: TableCard;
	network: Network;
	catalogue: CustomiseCatalogue;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	tab: CustomiseTab;
	onTab: (tab: CustomiseTab) => void;
	onHide: () => void;
	readOnly: boolean;
	onChange: (card: TableCard) => void;
}

export function TableSettings({
	card,
	network,
	catalogue,
	carriers,
	tab,
	onTab,
	onHide,
	readOnly,
	onChange,
}: TableSettingsProps) {
	const { t, i18n } = useLingui();
	const id = useId();
	const groupLabels = useGroupLabels();
	const [writing, setWriting] = useState<Formula | "new" | null>(null);
	const [query, setQuery] = useState("");
	const [flash, setFlash] = useState<readonly string[]>([]);
	const solved = network.results_run_id != null;
	const settings = formulaSettings(card);
	const full = card.columns.length >= MOST_COLUMNS;
	const count = t`${i18n.number(card.columns.length)} of ${i18n.number(MOST_COLUMNS)}`;
	const add = (formula: Formula) => {
		if (card.columns.some(({ id }) => id === formula.id)) return;
		onChange(withColumns(card, [...card.columns, formula]));
	};
	const tableType = catalogue.types.find(
		({ component_type }) => component_type === card.component_type,
	);
	const one = typeNounOne(tableType?.url_token ?? "") ?? card.component_type;
	const many = typePlural(catalogue.framework, card.component_type);
	// A column is one value per component of the table's type, which the table adds up.
	const refusal = (expression: string) => {
		if (!solved && readsResults(expression, catalogue.descriptions))
			return t`Reads results; solve this version first.`;
		if (
			writing !== "new" &&
			card.columns.some(
				({ id }) =>
					id === writtenFormula(expression, "").id && id !== writing?.id,
			)
		)
			return t`This table already has this formula.`;
		// A measure called with no type reads only the types it has rows of.
		const measures = unscopedMeasures(expression).flatMap((name) => {
			const measure = catalogue.measures.find((each) => each.name === name);
			return measure ? [{ name, types: measure.component_types ?? null }] : [];
		});
		const other = [
			...namedReferences(expression).map(({ type }) => type.name),
			...measures.flatMap(({ types }) =>
				types && !types.includes(card.component_type) ? types : [],
			),
		].find((type) => type !== card.component_type);
		if (other !== undefined)
			return t`This table lists ${many}, and ${other} is another component. Use an attribute of the ${one}, or change the table's Component.`;
		// The table never sends its Component, so the server reads every type the measure covers.
		const wide = measures.find(
			({ types }) => types?.length !== 1 || types[0] !== card.component_type,
		)?.name;
		if (wide !== undefined)
			return t`${wide}() also reads components other than ${many}. Name the component: ${wide}(${card.component_type}).`;
		const shape = shapeOf(
			expression,
			catalogue.descriptions,
			catalogue.measures,
			catalogue.builtIns,
		);
		if (shape?.components === false)
			return t`This gives one number, not one per ${one}, so there is nothing to split into rows. Write the value for each ${one}; the table adds each column up.`;
		return undefined;
	};
	// In place, so the column keeps its position, its sort and its conditions.
	const replace = (old: Formula, formula: Formula) => {
		if (card.columns.some(({ id }) => id === formula.id && id !== old.id))
			return;
		onChange({
			...card,
			columns: card.columns.map((column) =>
				column.id === old.id ? formula : column,
			),
			...(card.row_filter && {
				row_filter: card.row_filter.map((condition) =>
					condition.column === old.id
						? { ...condition, column: formula.id }
						: condition,
				),
			}),
		});
	};
	if (writing)
		return (
			<CustomiseFormula
				visible
				network={network}
				initial={writing === "new" ? "" : writing.expression}
				initialName={writing === "new" ? "" : givenName(writing)}
				initialUnit={writing === "new" ? "" : (writing.unit ?? "")}
				refusal={refusal}
				onApply={(expression, name, unit) => {
					setWriting(null);
					const formula = writtenFormula(expression, name, unit);
					if (writing === "new") add(formula);
					else replace(writing, formula);
				}}
				onClose={() => setWriting(null)}
				onHide={onHide}
			/>
		);
	const choices = valueChoices(
		i18n,
		groupLabels,
		card.component_type,
		catalogue.descriptions,
		catalogue.measures,
		catalogue.builtIns,
		network.derived_values ?? [],
		solved,
		catalogue.presets,
	);
	const taken = new Set(card.columns.map((formula) => formula.id));
	const labels = new Map(
		choices.flatMap(({ items }) =>
			items.map(({ label, formula }) => [formula.id, label] as const),
		),
	);
	const listed = (formula: Formula) =>
		labels.get(formula.id) ?? nameOf(i18n, formula);
	const top = card.columns.filter((formula) =>
		columnChecklistMatch(query, [listed(formula), formula.expression]),
	);
	const check = (formula: Formula, checked: boolean) => {
		if (checked) setFlash((ids) => [...ids, formula.id]);
		onChange(
			withColumns(
				card,
				checked
					? [...card.columns, formula]
					: card.columns.filter(({ id }) => id !== formula.id),
			),
		);
	};
	const groupings = groupingsOf(
		i18n,
		[card.component_type],
		catalogue.descriptions,
		solved,
	);
	const label =
		"flex items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:text-muted-foreground";
	const form = (
		<ScrollArea className="h-full" viewportClassName="*:h-full">
			<div className="flex h-full flex-col gap-3.5 p-4">
				<CustomiseSelect
					id={`${id}-component`}
					icon={<Blocks />}
					label={t`Component`}
					value={card.component_type}
					items={catalogue.types.map((type) => ({
						value: type.component_type,
						label: typeLabel(type.url_token),
						glyph: type.display.glyph,
					}))}
					onChange={(next) => {
						const rows = groupingsOf(
							i18n,
							[next],
							catalogue.descriptions,
							solved,
						);
						onChange({
							...card,
							component_type: next,
							group_by: rows.some(({ key }) => key === card.group_by)
								? card.group_by
								: (rows[0]?.key ?? ""),
							columns: [],
							sort: null,
							filter: null,
							row_filter: [],
						});
					}}
				/>
				<CustomiseSelect
					id={`${id}-rows`}
					icon={<Rows3 />}
					label={t`Rows`}
					value={card.group_by}
					items={groupings.map(({ key, label }) => ({ value: key, label }))}
					onChange={(group_by) =>
						onChange({
							...card,
							group_by,
							row_filter: (card.row_filter ?? []).filter(
								({ column }) => column !== ROWS_COLUMN,
							),
						})
					}
				/>
				{card.columns.length > 0 && (
					<div className="grid grid-cols-2 gap-2">
						<CustomiseSelect
							id={`${id}-sort`}
							icon={<ArrowDownUp />}
							label={t`Sort by`}
							value={
								card.sort?.column === null
									? ROWS
									: String(card.sort?.column ?? "")
							}
							items={[
								{
									value: ROWS,
									label:
										groupings.find(({ key }) => key === card.group_by)?.label ??
										card.group_by,
								},
								...card.columns.map((formula, index) => ({
									value: String(index),
									label: nameOf(i18n, formula),
								})),
							]}
							onChange={(next) =>
								onChange({
									...card,
									// Names read A to Z and a formula largest first, unless the sort
									// moves from one formula to another.
									sort:
										next === ROWS
											? { column: null, descending: false }
											: {
													column: Number(next),
													descending:
														card.sort?.column != null
															? card.sort.descending
															: true,
												},
								})
							}
						/>
						<CustomiseSelect
							id={`${id}-order`}
							icon={null}
							label={t`Order`}
							disabled={!card.sort}
							value={card.sort?.descending === false ? "asc" : "desc"}
							items={
								card.sort?.column === null
									? [
											{ value: "asc", label: t`A to Z` },
											{ value: "desc", label: t`Z to A` },
										]
									: [
											{ value: "desc", label: t`Largest first` },
											{ value: "asc", label: t`Smallest first` },
										]
							}
							onChange={(next) =>
								onChange({
									...card,
									sort: {
										column: card.sort ? card.sort.column : null,
										descending: next === "desc",
									},
								})
							}
						/>
					</div>
				)}
				<div className="flex items-center gap-2.5">
					<Switch
						id={`${id}-total`}
						disabled={readOnly}
						checked={card.total}
						onCheckedChange={(total) => onChange({ ...card, total })}
					/>
					<Label htmlFor={`${id}-total`}>{t`Show a total row`}</Label>
				</div>
				<section
					aria-labelledby={`${id}-columns`}
					className="flex min-h-50 flex-col gap-1.5"
				>
					<span
						id={`${id}-columns`}
						className={cn(label, "font-medium text-sm")}
					>
						<Columns3 />
						{t`Columns`}
						<span className="ms-auto font-normal text-muted-foreground text-xs tabular-nums">
							{count}
						</span>
					</span>
					<ColumnChecklistSearch value={query} onChange={setQuery} />
					<DragDropProvider
						onDragEnd={({ operation: { source }, canceled }) => {
							if (canceled || !isSortable(source)) return;
							const { initialIndex, index } = source;
							const from = card.columns.indexOf(top[initialIndex] as Formula);
							const to = card.columns.indexOf(top[index] as Formula);
							if (from === to || from < 0 || to < 0) return;
							const moved = [...card.columns];
							const [column] = moved.splice(from, 1);
							if (column) moved.splice(to, 0, column);
							onChange(withColumns(card, moved));
							trackSettled("column_moved", { grid: "table_card_settings" });
						}}
					>
						<ColumnChecklistList
							query={query}
							className="min-h-0"
							lead={
								top.length > 0
									? {
											label: t`In the table`,
											children: top.map((formula, index) => (
												<TableSettingsColumn
													key={formula.id}
													formula={formula}
													name={listed(formula)}
													index={index}
													readOnly={readOnly}
													flash={flash.includes(formula.id)}
													onFlashed={() =>
														setFlash((ids) =>
															ids.filter((each) => each !== formula.id),
														)
													}
													onRemove={() => check(formula, false)}
													onEdit={() => setWriting(formula)}
												/>
											)),
										}
									: undefined
							}
							groups={choices.map(({ value, items }) => ({
								label: value,
								toggle: false,
								items: items
									.filter(({ formula }) => !taken.has(formula.id))
									.map(({ label, formula }) => ({
										id: formula.id,
										name: label,
										detail: formula.unit,
										label: t`Show ${label}`,
										checked: taken.has(formula.id),
										disabled: readOnly || (full && !taken.has(formula.id)),
										search: [label, formula.expression],
									})),
							}))}
							onCheck={([item]) => {
								const choice = choices
									.flatMap((group) => group.items)
									.find(({ formula }) => formula.id === item?.id);
								if (choice) check(choice.formula, !taken.has(item?.id ?? ""));
							}}
						/>
						<DragOverlay>
							{(source) => {
								const formula = card.columns.find(({ id }) => id === source.id);
								return (
									formula && (
										<div className="rounded-md border bg-card px-2 py-1 text-sm shadow-float">
											{nameOf(i18n, formula)}
										</div>
									)
								);
							}}
						</DragOverlay>
					</DragDropProvider>
					{!readOnly && (
						<div className="border-t pt-1.5">
							<Button
								variant="ghost"
								size="sm"
								disabled={full || card.component_type === ""}
								className="w-full justify-start"
								onClick={() => setWriting("new")}
							>
								<span className="text-primary italic">{FORMULA}</span>
								{t`Write a formula…`}
							</Button>
						</div>
					)}
				</section>
			</div>
		</ScrollArea>
	);
	const pypsa = network.framework.toLowerCase() === "pypsa";
	const unfit =
		card.columns.length === 0
			? undefined
			: unfilterable(settings, network.framework);
	return (
		<>
			<CustomiseHeader onHide={onHide}>
				<CustomiseTitle>{t`Customise`}</CustomiseTitle>
			</CustomiseHeader>
			{
				<Tabs
					value={tab}
					onValueChange={(next) => onTab(next as CustomiseTab)}
					className="min-h-0 flex-1 gap-0"
				>
					<TabsList
						variant="line"
						className="w-full justify-start gap-4 border-b px-4"
					>
						<TabsTrigger value="chart" className="flex-none px-0.5">
							{t`Table`}
						</TabsTrigger>
						<TabsTrigger
							value="filters"
							disabled={
								card.component_type === "" || !pypsa || unfit === "named"
							}
							className="flex-none px-0.5"
						>
							{t`Filters`}
						</TabsTrigger>
					</TabsList>
					<TabsContent value="filters" className="min-h-0">
						<ScrollArea className="h-full">
							<ChartFilters
								network={network}
								settings={settings}
								descriptions={[
									...catalogue.descriptions,
									...catalogue.referenced,
								]}
								carriers={carriers}
								typeNoun={typePlural(catalogue.framework, card.component_type)}
								readOnly={readOnly}
								onChange={(filter) =>
									onChange({
										...card,
										filter: storedFilter({ ...settings, filter }),
									})
								}
							/>
						</ScrollArea>
					</TabsContent>
					<TabsContent value="chart" className="min-h-0">
						{form}
					</TabsContent>
				</Tabs>
			}
		</>
	);
}

function TableSettingsColumn({
	formula,
	name,
	index,
	readOnly,
	flash,
	onFlashed,
	onRemove,
	onEdit,
}: {
	formula: Formula;
	name: string;
	index: number;
	readOnly: boolean;
	flash: boolean;
	onFlashed: () => void;
	onRemove: () => void;
	onEdit: () => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const { ref, handleRef, isDragging } = useSortable({
		id: formula.id,
		index,
		disabled: readOnly,
	});
	// A ticked column arrives here as its box in a group goes, taking the focus with it.
	const arrived = useRef(flash);
	useEffect(() => {
		if (arrived.current && document.activeElement === document.body)
			document.getElementById(id)?.focus();
	}, [id]);
	const item: ColumnChecklistItem = {
		id: formula.id,
		name: authored(formula) ? (
			<>
				<span aria-hidden className="me-1.5 text-primary italic">
					{FORMULA}
				</span>
				{name}
			</>
		) : (
			name
		),
		detail: formula.unit,
		label: t`Show ${name}`,
		checked: true,
		disabled: readOnly,
		search: [],
	};
	return (
		<div
			ref={ref}
			data-table-column
			className={cn("flex items-center", isDragging && "opacity-50")}
		>
			<ColumnChecklistRow
				id={id}
				item={item}
				className={cn("min-w-0 flex-1", flash && "animate-type-reveal-glow")}
				onAnimationEnd={onFlashed}
				onChange={onRemove}
				handle={
					<Button
						ref={handleRef}
						variant="ghost"
						size="icon-xs"
						aria-label={t`Move ${name}`}
						aria-roledescription={t`sortable`}
						disabled={readOnly}
						className="-me-1 cursor-grab text-muted-foreground"
					>
						<GripVerticalIcon />
					</Button>
				}
			/>
			{authored(formula) && !readOnly && (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t`Edit ${name}`}
					className="text-muted-foreground"
					onClick={onEdit}
				>
					<PencilIcon />
				</Button>
			)}
		</div>
	);
}

/** The name a person gave a written formula; empty where it is named by its text. */
const givenName = (formula: Formula) =>
	formula.name === writtenFormula(formula.expression, "").name
		? ""
		: formula.name;
