import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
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
import { CalculatedColumnEditor } from "@/features/visualisation/calculated-column-editor";
import {
	isCalculated,
	usersOf,
} from "@/features/visualisation/calculated-columns";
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
import type {
	Formula,
	TableCard,
	TableColumn,
} from "@/features/visualisation/model";
import {
	authored,
	groupingsOf,
	nameOf,
	readsResults,
	shapeOf,
	typesRead,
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
	Rows3,
} from "@/ui/icons";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import { Switch } from "@/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";

// A table reads at most this many formulas in its one request.
const MOST_COLUMNS = 24;
const FORMULA = "ƒ";
const CALCULATED = "=";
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
	const [writing, setWriting] = useState(false);
	const [calculating, setCalculating] = useState(false);
	const [removing, setRemoving] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [flash, setFlash] = useState<readonly string[]>([]);
	const solved = network.results_run_id != null;
	const settings = formulaSettings(card);
	const full = card.columns.length >= MOST_COLUMNS;
	const count = t`${i18n.number(card.columns.length)} of ${i18n.number(MOST_COLUMNS)}`;
	const add = (formula: TableColumn) => {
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
		const other = typesRead(expression).find(
			(type) => type !== card.component_type,
		);
		if (other !== undefined)
			return t`This table lists ${many}, and ${other} is another component. Use an attribute of the ${one}, or change the table's Component.`;
		const shape = shapeOf(
			expression,
			catalogue.descriptions,
			catalogue.measures,
			catalogue.builtIns,
		);
		if (shape?.components === false)
			return t`This adds up every ${one} into one number, so there is nothing to split into rows. Write the value for one ${one}; the table adds each column up.`;
		return undefined;
	};
	if (calculating)
		return (
			<CalculatedColumnEditor
				columns={card.columns}
				onApply={(column) => {
					setCalculating(false);
					add(column);
				}}
				onClose={() => setCalculating(false)}
				onHide={onHide}
			/>
		);
	if (writing)
		return (
			<CustomiseFormula
				visible
				network={network}
				initial=""
				initialName=""
				refusal={refusal}
				onApply={(expression, name) => {
					setWriting(false);
					add(writtenFormula(expression, name));
				}}
				onClose={() => setWriting(false)}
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
		if (!checked && usersOf(card.columns, formula.id).length > 0) {
			setRemoving(formula.id);
			return;
		}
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
	// A calculated column never outlives a column it reads.
	const removeWithUsers = (id: string) => {
		const gone = new Set([
			id,
			...usersOf(card.columns, id).map((user) => user.id),
		]);
		setRemoving(null);
		onChange(
			withColumns(
				card,
				card.columns.filter((column) => !gone.has(column.id)),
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
													removing={
														removing === formula.id
															? {
																	column: nameOf(i18n, formula),
																	users: usersOf(card.columns, formula.id).map(
																		(user) => nameOf(i18n, user),
																	),
																	onConfirm: () => removeWithUsers(formula.id),
																	onCancel: () => setRemoving(null),
																}
															: undefined
													}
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
								onClick={() => setWriting(true)}
							>
								<span className="text-primary italic">{FORMULA}</span>
								{t`Write a formula…`}
							</Button>
							<Button
								variant="ghost"
								size="sm"
								disabled={
									full || !card.columns.some((column) => !isCalculated(column))
								}
								className="w-full justify-start"
								onClick={() => setCalculating(true)}
							>
								<span className="font-semibold text-primary">{CALCULATED}</span>
								{t`Calculated from columns…`}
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
	removing,
}: {
	formula: TableColumn;
	name: string;
	index: number;
	readOnly: boolean;
	flash: boolean;
	onFlashed: () => void;
	onRemove: () => void;
	/** Asks before a column goes that calculated columns read. */
	removing?: {
		column: string;
		users: string[];
		onConfirm: () => void;
		onCancel: () => void;
	};
}) {
	const { t } = useLingui();
	const id = useId();
	const users = removing?.users.join(", ") ?? "";
	const column = removing?.column ?? name;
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
		name: isCalculated(formula) ? (
			<>
				<span aria-hidden className="me-1.5 font-semibold text-primary">
					{CALCULATED}
				</span>
				{name}
			</>
		) : authored(formula) ? (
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
		<div ref={ref} data-table-column className={cn(isDragging && "opacity-50")}>
			<ColumnChecklistRow
				id={id}
				item={item}
				className={cn(flash && "animate-type-reveal-glow")}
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
			{removing && (
				<div
					role="alert"
					className="mx-1 mb-1 flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-2.5 text-sm"
				>
					<p>
						{plural(removing.users.length, {
							one: `${users} is calculated from ${column}. Removing ${column} removes it too.`,
							other: `${users} are calculated from ${column}. Removing ${column} removes them too.`,
						})}
					</p>
					<div className="flex justify-end gap-2">
						<Button variant="outline" size="xs" onClick={removing.onCancel}>
							{t`Keep ${column}`}
						</Button>
						<Button
							variant="destructive"
							size="xs"
							onClick={removing.onConfirm}
						>
							{removing.users.length === 1
								? t`Remove both`
								: t`Remove them all`}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}
