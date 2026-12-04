import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useLingui } from "@lingui/react/macro";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { useId, useRef, useState } from "react";
import {
	type ColumnChecklistItem,
	ColumnChecklistList,
	ColumnChecklistRow,
	ColumnChecklistSearch,
	columnChecklistMatch,
} from "@/components/column-checklist";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { typeLabel, typePlural } from "@/features/networks/utils";
import {
	formulaSettings,
	storedFilter,
	withColumns,
} from "@/features/visualisation/cards";
import {
	ChartFilters,
	ChartFiltersOperator,
} from "@/features/visualisation/chart-filters";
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
	TableRowCondition,
} from "@/features/visualisation/model";
import {
	authored,
	groupingsOf,
	nameOf,
	readsResults,
	valueChoices,
	writtenFormula,
} from "@/features/visualisation/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	ArrowDownUp,
	Blocks,
	ChevronDownIcon,
	Columns3,
	GripVerticalIcon,
	PlusIcon,
	Rows3,
	XIcon,
} from "@/ui/icons";
import { Input } from "@/ui/input";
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
	const [writing, setWriting] = useState(false);
	const [query, setQuery] = useState("");
	// Ticked in a group but drawn there until the list settles, so nothing jumps under the pointer.
	const [pending, setPending] = useState<readonly string[]>([]);
	const [flash, setFlash] = useState<readonly string[]>([]);
	const settle = () => {
		if (pending.length === 0) return;
		setFlash(pending);
		setPending([]);
	};
	const solved = network.results_run_id != null;
	const settings = formulaSettings(card);
	const full = card.columns.length >= MOST_COLUMNS;
	const count = t`${i18n.number(card.columns.length)} of ${i18n.number(MOST_COLUMNS)}`;
	const add = (formula: Formula) => {
		if (card.columns.some(({ id }) => id === formula.id)) return;
		onChange(withColumns(card, [...card.columns, formula]));
	};
	if (writing)
		return (
			<CustomiseFormula
				visible
				network={network}
				initial=""
				initialName=""
				refusal={(expression) =>
					!solved && readsResults(expression, catalogue.descriptions)
						? t`Reads results; solve this version first.`
						: undefined
				}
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
	const top = card.columns.filter(
		(formula) =>
			!pending.includes(formula.id) &&
			columnChecklistMatch(query, [listed(formula), formula.expression]),
	);
	const check = (formula: Formula, checked: boolean) => {
		setPending((ids) =>
			checked
				? [...ids, formula.id]
				: ids.filter((each) => each !== formula.id),
		);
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
					onChange={(group_by) => onChange({ ...card, group_by })}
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
					<ColumnChecklistSearch
						value={query}
						onChange={(next) => {
							setQuery(next);
							settle();
						}}
					/>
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
							onLeave={settle}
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
												/>
											)),
										}
									: undefined
							}
							groups={choices.map(({ value, items }) => ({
								label: value,
								toggle: false,
								items: items
									.filter(
										({ formula }) =>
											!taken.has(formula.id) || pending.includes(formula.id),
									)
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
								card.component_type === "" ||
								(pypsa ? unfit === "named" : card.columns.length === 0)
							}
							className="flex-none px-0.5"
						>
							{t`Filters`}
						</TabsTrigger>
					</TabsList>
					<TabsContent value="filters" className="min-h-0">
						<ScrollArea className="h-full">
							{pypsa && (
								<ChartFilters
									network={network}
									settings={settings}
									descriptions={[
										...catalogue.descriptions,
										...catalogue.referenced,
									]}
									carriers={carriers}
									typeNoun={typePlural(
										catalogue.framework,
										card.component_type,
									)}
									readOnly={readOnly}
									onChange={(filter) =>
										onChange({
											...card,
											filter: storedFilter({ ...settings, filter }),
										})
									}
								/>
							)}
							<TableSettingsColumnFilters
								card={card}
								readOnly={readOnly}
								onChange={onChange}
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
}: {
	formula: Formula;
	name: string;
	index: number;
	readOnly: boolean;
	flash: boolean;
	onFlashed: () => void;
	onRemove: () => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const { ref, handleRef, isDragging } = useSortable({
		id: formula.id,
		index,
		disabled: readOnly,
	});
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
		</div>
	);
}

// What a value's box takes as typed: digits, commas, one decimal point, a leading minus.
const TYPED = /^-?[\d,]*\.?\d*$/;

function TableSettingsColumnFilters({
	card,
	readOnly,
	onChange,
}: {
	card: TableCard;
	readOnly: boolean;
	onChange: (card: TableCard) => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const conditions = card.row_filter ?? [];
	const set = (row_filter: TableRowCondition[]) =>
		onChange({ ...card, row_filter });
	const [first] = card.columns;
	// Conditions carry no id, so each row holds one of its own while it stays.
	const ids = useRef<string[]>([]);
	while (ids.current.length < conditions.length)
		ids.current.push(crypto.randomUUID());
	const rows = conditions.map((condition, at) => ({
		key: ids.current[at] ?? String(at),
		condition,
		at,
	}));
	return (
		<section
			aria-labelledby={`${id}-heading`}
			className="flex flex-col gap-3 border-t p-4"
		>
			<div className="flex flex-col gap-0.5">
				<h3 id={`${id}-heading`} className="font-medium text-sm">
					{t`Column values`}
				</h3>
				<p className="text-muted-foreground text-xs">
					{t`Keeps the rows whose values meet every condition.`}
				</p>
			</div>
			{rows.map(({ key, condition, at }) => (
				<TableSettingsColumnFilter
					key={key}
					card={card}
					condition={condition}
					position={at + 1}
					readOnly={readOnly}
					onChange={(change) =>
						set(
							conditions.map((each, other) =>
								other === at ? { ...each, ...change } : each,
							),
						)
					}
					onRemove={() => {
						ids.current.splice(at, 1);
						set(conditions.filter((_, other) => other !== at));
					}}
				/>
			))}
			<Button
				variant="outline"
				size="sm"
				className="self-start border-dashed"
				disabled={readOnly || first === undefined}
				onClick={() =>
					first &&
					set([...conditions, { column: first.id, operator: ">", values: [] }])
				}
			>
				<PlusIcon />
				{t`Add a column filter`}
			</Button>
		</section>
	);
}

function TableSettingsColumnFilter({
	card,
	condition,
	position,
	readOnly,
	onChange,
	onRemove,
}: {
	card: TableCard;
	condition: TableRowCondition;
	position: number;
	readOnly: boolean;
	onChange: (change: Partial<TableRowCondition>) => void;
	onRemove: () => void;
}) {
	const { t, i18n } = useLingui();
	const column = card.columns.find(({ id }) => id === condition.column);
	const name = column ? nameOf(i18n, column) : condition.column;
	const blank = condition.operator === "in" || condition.operator === "not in";
	return (
		<fieldset
			aria-label={t`Column filter ${position}`}
			className="flex min-w-0 items-center gap-2 rounded-lg border p-2"
		>
			<DropdownMenu>
				<DropdownMenuTrigger
					disabled={readOnly}
					aria-label={t`${name} column`}
					render={
						<Button
							variant="outline"
							className="min-w-0 flex-1 justify-between font-normal"
						/>
					}
				>
					<span className="truncate">{name}</span>
					<ChevronDownIcon className="text-muted-foreground" />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start">
					<DropdownMenuRadioGroup
						value={condition.column}
						onValueChange={(next) => onChange({ column: String(next) })}
					>
						{card.columns.map((formula) => (
							<DropdownMenuRadioItem key={formula.id} value={formula.id}>
								{nameOf(i18n, formula)}
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
			<ChartFiltersOperator
				label={name}
				kind="number"
				blank
				operator={condition.operator}
				disabled={readOnly}
				onChange={(operator) =>
					onChange({
						operator,
						values:
							operator === "in" || operator === "not in"
								? [null]
								: blank
									? []
									: condition.values,
					})
				}
			/>
			{!blank && (
				<Input
					aria-label={t`${name} value`}
					inputMode="decimal"
					className="w-24"
					disabled={readOnly}
					value={condition.values[0] ?? ""}
					onChange={(event) => {
						const next = event.target.value;
						if (TYPED.test(next)) onChange({ values: next ? [next] : [] });
					}}
				/>
			)}
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={t`Remove the ${name} column filter`}
				disabled={readOnly}
				onClick={onRemove}
			>
				<XIcon />
			</Button>
		</fieldset>
	);
}
