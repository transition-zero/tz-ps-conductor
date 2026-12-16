import { Trans, useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type {
	FilterConditionOperator,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	Fragment,
	type ReactNode,
	useEffect,
	useEffectEvent,
	useId,
	useState,
} from "react";
import { FILTER_PAUSE } from "@/features/visualisation/constants";
import { FilterValues } from "@/features/visualisation/filter-values";
import {
	type ChartFilter,
	type ChartFilterCondition,
	type FilterField,
	type FilterFieldGroup,
	filterFields,
	isApplied,
	nounFor,
	valueFilter,
} from "@/features/visualisation/filters";
import { usePageFilter } from "@/features/visualisation/use-page-filter";
import {
	answeredNumber,
	type ChartSettings,
} from "@/features/visualisation/utils";
import { countQueryOptions } from "@/features/visualisation/values-query";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import {
	Combobox,
	ComboboxCollection,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxInput,
	ComboboxItem,
	ComboboxLabel,
	ComboboxList,
	ComboboxTrigger,
} from "@/ui/combobox";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon, PlusIcon, XIcon } from "@/ui/icons";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

// What the number box takes as typed: digits, commas, one decimal point, a leading minus.
const TYPED = /^-?[\d,]*\.?\d*$/;

export interface ChartFiltersProps {
	network: Network;
	settings: ChartSettings;
	// The type's own description and those its references name.
	descriptions: Parameters<typeof filterFields>[1];
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	// The type's plural name in lower case, as "generators".
	typeNoun: string;
	readOnly: boolean;
	onChange: (filter: ChartFilter) => void;
	/**
	 * The page filter's rows: joined by "and" alone, with no count, and each value list
	 * counted under the page's other conditions.
	 */
	page?: boolean;
}

export function ChartFilters({
	network,
	settings,
	descriptions,
	carriers,
	typeNoun,
	readOnly,
	onChange,
	page = false,
}: ChartFiltersProps) {
	const { t } = useLingui();
	const { match, conditions } = settings.filter;
	const groups = filterFields(settings.componentType, descriptions);
	const fields = groups.flatMap((group) => group.fields);
	const set = (change: Partial<ChartFilter>) =>
		onChange({ ...settings.filter, ...change });
	const update = (id: string, change: Partial<ChartFilterCondition>) =>
		set({
			conditions: conditions.map((condition) =>
				condition.id === id ? { ...condition, ...change } : condition,
			),
		});
	const startOn = (field: FilterField) => ({
		key: field.key,
		operator: (field.kind === "number" ? ">" : "in") as FilterConditionOperator,
		values: [],
	});
	const taken = (except?: string) =>
		new Set(conditions.flatMap(({ id, key }) => (id === except ? [] : [key])));
	return (
		<div className="flex flex-col gap-3 p-4">
			<div className="flex items-center justify-between gap-2">
				{page ? (
					<p className="text-muted-foreground text-xs">
						{t`Applies to every card whose components have the attribute.`}
					</p>
				) : (
					<ChartFiltersMatch
						network={network}
						settings={settings}
						typeNoun={typeNoun}
					/>
				)}
				<Button
					variant="ghost"
					size="sm"
					disabled={readOnly || conditions.length === 0}
					onClick={() => set({ conditions: [] })}
				>
					{t`Clear all`}
				</Button>
			</div>
			{conditions.map((condition, index) => {
				const field = fields.find(({ key }) => key === condition.key);
				return (
					<Fragment key={condition.id}>
						{index > 0 && page && (
							<span className="-my-1 ps-0.5 text-muted-foreground text-xs">
								{t`and`}
							</span>
						)}
						{index > 0 && !page && (
							<div className="-my-1 flex items-center gap-2">
								<span className="h-px w-3 bg-border" />
								<Button
									variant="outline"
									size="xs"
									className="rounded-full"
									disabled={readOnly}
									aria-describedby={`${condition.id}-joins`}
									onClick={() =>
										set({ match: match === "all" ? "any" : "all" })
									}
								>
									{match === "all" ? t`and` : t`or`}
								</Button>
								<span id={`${condition.id}-joins`} className="sr-only">
									{match === "all"
										? t`Every filter must match. Switch to any.`
										: t`Any filter can match. Switch to every.`}
								</span>
								<span className="h-px flex-1 bg-border" />
							</div>
						)}
						<ChartFiltersRow
							network={network}
							settings={settings}
							condition={condition}
							position={index + 1}
							field={field}
							groups={groups}
							taken={taken(condition.id)}
							carriers={carriers}
							typeNoun={typeNoun}
							readOnly={readOnly}
							page={page}
							onChange={(change) => update(condition.id, change)}
							onField={(next) => {
								if (next.key !== condition.key)
									update(condition.id, startOn(next));
							}}
							onRemove={() =>
								set({
									conditions: conditions.filter(
										({ id }) => id !== condition.id,
									),
								})
							}
						/>
					</Fragment>
				);
			})}
			<ChartFiltersAttributes
				groups={groups}
				type={settings.componentType}
				taken={taken()}
				disabled={readOnly}
				name={page ? t`Add a condition` : t`Add filter`}
				page={page}
				className="self-start border-dashed [&>svg:last-child]:hidden"
				data-add-filter
				onPick={(field) =>
					set({
						conditions: [
							...conditions,
							{ id: crypto.randomUUID(), ...startOn(field) },
						],
					})
				}
			>
				<PlusIcon />
				{page ? t`Add a condition` : t`Add filter`}
			</ChartFiltersAttributes>
		</div>
	);
}

function ChartFiltersMatch({
	network,
	settings,
	typeNoun,
}: {
	network: Network;
	settings: ChartSettings;
	typeNoun: string;
}) {
	const { t, i18n } = useLingui();
	const every = {
		component_type: settings.componentType,
		match: "all" as const,
		conditions: [],
	};
	const { project, name } = network;
	const { conditions } = usePageFilter();
	const total = useQuery(
		countQueryOptions(project, name, network, every, [], conditions),
	);
	const kept = useQuery({
		...countQueryOptions(
			project,
			name,
			network,
			valueFilter(settings, network.framework) ?? every,
			[],
			conditions,
		),
		placeholderData: keepPreviousData,
	});
	const count = (answer: typeof total.data) =>
		answer && answeredNumber(answer.series[0]?.values[0] ?? null);
	const n = count(kept.data);
	const m = count(total.data);
	if (kept.isError || total.isError)
		return (
			<p className="text-muted-foreground text-sm">{t`The count could not be read.`}</p>
		);
	if (n == null || m == null) return <span />;
	const keeps = i18n.number(n);
	const of = i18n.number(m);
	return (
		<p className="text-muted-foreground text-sm">
			<Trans>
				<strong className="font-semibold text-base text-foreground tabular-nums">
					{keeps}
				</strong>{" "}
				{/* biome-ignore lint/style/noJsxLiterals: the message holds markup */}
				of {of} {typeNoun}
			</Trans>
		</p>
	);
}

function ChartFiltersRow({
	network,
	settings,
	condition,
	position,
	field,
	groups,
	taken,
	carriers,
	typeNoun,
	readOnly,
	page,
	onChange,
	onField,
	onRemove,
}: {
	network: Network;
	settings: ChartSettings;
	condition: ChartFilterCondition;
	position: number;
	field: FilterField | undefined;
	groups: FilterFieldGroup[];
	taken: ReadonlySet<string>;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	typeNoun: string;
	readOnly: boolean;
	page: boolean;
	onChange: (change: Partial<ChartFilterCondition>) => void;
	onField: (field: FilterField) => void;
	onRemove: () => void;
}) {
	const { t, i18n } = useLingui();
	const shown: FilterField = field ?? {
		key: condition.key,
		label: condition.key,
		noun: condition.key,
		unit: null,
		// A guess from the saved values, so the editors stay locked until it is described.
		kind: !["in", "not in"].includes(condition.operator)
			? "number"
			: condition.values.length > 0 &&
					condition.values.every(
						(value) => value === "True" || value === "False",
					)
				? "bool"
				: "text",
	};
	const label = shown.label;
	const noun = nounFor(i18n, shown.noun, 1);
	const typed = condition.values[0] ?? "";
	// The box holds what is typed and saves it once typing pauses: each save sends the
	// chart's request and the count.
	const [draft, setDraft] = useState(typed);
	useEffect(() => setDraft(typed), [typed]);
	const commit = (next: string) =>
		onChange({ values: next === "" ? [] : [next] });
	// The card hands a new onChange on each render, which must not restart the pause.
	const commitLater = useEffectEvent(commit);
	useEffect(() => {
		if (draft === typed) return;
		const timer = setTimeout(() => commitLater(draft), FILTER_PAUSE);
		return () => clearTimeout(timer);
	}, [draft, typed]);
	const applied = isApplied(
		shown.kind === "number"
			? { ...condition, values: draft === "" ? [] : [draft] }
			: condition,
	);
	const locked = readOnly || field === undefined;
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset would restyle the row
		<div
			role="group"
			aria-label={t`Filter ${position}`}
			className="flex flex-col gap-2 rounded-lg border p-2"
		>
			<div className="flex min-w-0 items-center gap-2">
				<ChartFiltersAttributes
					groups={groups}
					type={settings.componentType}
					taken={taken}
					disabled={readOnly}
					name={t`${label} attribute`}
					page={page}
					className="min-w-0 flex-1 justify-start font-normal"
					current={field}
					tip={`${label} · ${shown.key}`}
					onPick={onField}
				>
					<span className="min-w-0 truncate">{label}</span>{" "}
					{/* The key takes only the room the label leaves. */}
					<span className="w-0 min-w-0 flex-1 truncate text-start font-mono text-muted-foreground text-xs">
						{shown.key}
					</span>
				</ChartFiltersAttributes>
				{shown.kind === "bool" ? (
					<ToggleGroup
						aria-label={label}
						disabled={locked}
						value={condition.values.flatMap((value) =>
							value === null ? [] : [value],
						)}
						onValueChange={(next) => onChange({ values: next.slice(-1) })}
					>
						<ToggleGroupItem value="True">{t`Yes`}</ToggleGroupItem>
						<ToggleGroupItem value="False">{t`No`}</ToggleGroupItem>
					</ToggleGroup>
				) : (
					<ChartFiltersOperator
						label={label}
						kind={shown.kind}
						operator={condition.operator}
						disabled={locked}
						onChange={(operator) => onChange({ operator })}
					/>
				)}
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={t`Remove the ${label} filter`}
					disabled={readOnly}
					onClick={onRemove}
				>
					<XIcon />
				</Button>
			</div>
			{shown.kind === "text" && (
				<FilterValues
					key={condition.key}
					network={network}
					settings={settings}
					condition={condition}
					field={shown}
					carriers={carriers}
					typeNoun={typeNoun}
					disabled={locked}
					page={page}
					onChange={(values) => onChange({ values })}
				/>
			)}
			{shown.kind === "number" && (
				<InputGroup>
					<InputGroupInput
						aria-label={label}
						aria-describedby={
							[
								applied ? "" : `${condition.id}-unapplied`,
								shown.unit ? `${condition.id}-unit` : "",
							]
								.filter(Boolean)
								.join(" ") || undefined
						}
						inputMode="decimal"
						disabled={locked}
						value={draft}
						onChange={(event) => {
							const next = event.target.value;
							if (TYPED.test(next)) setDraft(next);
						}}
						onBlur={() => {
							if (draft !== typed) commit(draft);
						}}
					/>
					{shown.unit && (
						<InputGroupAddon align="inline-end">
							<InputGroupText id={`${condition.id}-unit`}>
								{shown.unit}
							</InputGroupText>
						</InputGroupAddon>
					)}
				</InputGroup>
			)}
			{shown.kind === "text" && condition.values.length === 0 && (
				<p className="text-muted-foreground text-xs">
					{t`Not applied until you choose at least one ${noun}`}
				</p>
			)}
			{shown.kind === "bool" && condition.values.length === 0 && (
				<p className="text-muted-foreground text-xs">
					{t`Not applied until you choose Yes or No`}
				</p>
			)}
			{shown.kind === "number" && !applied && (
				<p
					id={`${condition.id}-unapplied`}
					className="text-muted-foreground text-xs"
				>
					{t`Not applied until you enter a number`}
				</p>
			)}
		</div>
	);
}

export function ChartFiltersOperator({
	label,
	kind,
	operator,
	blank = false,
	disabled,
	onChange,
}: {
	label: string;
	kind: "text" | "number";
	operator: FilterConditionOperator;
	/** Also offers Blank and Not blank, as `in` and `not in` no value. */
	blank?: boolean;
	disabled: boolean;
	onChange: (operator: FilterConditionOperator) => void;
}) {
	const { t } = useLingui();
	const id = useId();
	const choices: {
		value: FilterConditionOperator;
		label: string;
		aside: string;
	}[] =
		kind === "text"
			? [
					{ value: "in", label: t`is any of`, aside: t`Chart only these` },
					{
						value: "not in",
						label: t`is none of`,
						aside: t`Chart everything except these`,
					},
				]
			: [
					{ value: "=", label: t`Equals`, aside: "=" },
					{ value: "!=", label: t`Does not equal`, aside: "≠" },
					{ value: ">", label: t`Greater than`, aside: ">" },
					{ value: ">=", label: t`Greater than or equal to`, aside: "≥" },
					{ value: "<", label: t`Less than`, aside: "<" },
					{ value: "<=", label: t`Less than or equal to`, aside: "≤" },
					...(blank
						? [
								{ value: "in" as const, label: t`Blank`, aside: "" },
								{ value: "not in" as const, label: t`Not blank`, aside: "" },
							]
						: []),
				];
	const current = choices.find(({ value }) => value === operator);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				disabled={disabled}
				aria-label={t`${label} operator`}
				aria-describedby={`${id}-shown`}
				render={
					<Button
						variant="outline"
						className={
							kind === "text"
								? "w-30 justify-between font-normal"
								: "w-44 justify-between font-normal"
						}
					/>
				}
			>
				<span id={`${id}-shown`} className="truncate">
					{current?.label}
				</span>
				<ChevronDownIcon className="text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="w-auto min-w-(--anchor-width)"
			>
				<DropdownMenuRadioGroup
					value={operator}
					onValueChange={(next) => onChange(next as FilterConditionOperator)}
				>
					{choices.map(({ value, label, aside }) => (
						<DropdownMenuRadioItem
							key={value}
							value={value}
							className={cn(
								// The check sits before the words, and the symbol after them.
								"ps-7 pe-2 *:data-[slot=dropdown-menu-radio-item-indicator]:start-2 *:data-[slot=dropdown-menu-radio-item-indicator]:end-auto",
								kind === "text"
									? "flex-col items-start gap-0"
									: "justify-between gap-6 whitespace-nowrap",
							)}
						>
							<span>{label}</span>
							<span className="text-muted-foreground text-xs">{aside}</span>
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function ChartFiltersAttributes({
	groups,
	type,
	taken,
	current,
	disabled,
	name,
	page,
	className,
	tip,
	children,
	onPick,
	...rest
}: {
	groups: FilterFieldGroup[];
	type: string;
	taken: ReadonlySet<string>;
	current?: FilterField;
	disabled: boolean;
	// A combobox takes no name from its content.
	name: string;
	page: boolean;
	className: string;
	// The closed control truncates its label and key; this shows both whole.
	tip?: string;
	children: ReactNode;
	onPick: (field: FilterField) => void;
	"data-add-filter"?: boolean;
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const items = groups.map(({ through, fields }) => ({
		value: through === null ? type : t`Through its ${through}`,
		items: fields,
	}));
	return (
		<Combobox<FilterField>
			open={open}
			onOpenChange={setOpen}
			items={items}
			value={current ?? null}
			itemToStringLabel={(field) => `${field.label} ${field.key}`}
			isItemEqualToValue={(a, b) => a.key === b.key}
			onValueChange={(field) => {
				if (field) onPick(field);
			}}
		>
			<Tooltip disabled={tip === undefined || open}>
				<TooltipTrigger
					render={
						<ComboboxTrigger
							{...rest}
							aria-label={name}
							disabled={disabled}
							className={buttonVariants({ variant: "outline", className })}
						/>
					}
				>
					{children}
				</TooltipTrigger>
				<TooltipContent>{tip}</TooltipContent>
			</Tooltip>
			<ComboboxContent
				variant={page ? "panel" : "default"}
				className="flex min-w-96 flex-col"
			>
				<ComboboxInput
					showTrigger={false}
					placeholder={t`Search attributes`}
					aria-label={t`Search attributes`}
				/>
				<ComboboxEmpty>{t`No attribute matches.`}</ComboboxEmpty>
				<ComboboxList>
					{(group: (typeof items)[number]) => (
						<ComboboxGroup key={group.value} items={group.items}>
							<ComboboxLabel>{group.value}</ComboboxLabel>
							<ComboboxCollection>
								{(field: FilterField) => {
									// A number can take a lower and an upper bound.
									const used =
										field.kind !== "number" &&
										field.key !== current?.key &&
										taken.has(field.key);
									const unit = field.unit;
									const kind = used
										? t`In use`
										: field.kind === "bool"
											? t`yes / no`
											: field.kind === "number"
												? unit
													? t`number · ${unit}`
													: t`number`
												: "";
									return (
										<ComboboxItem key={field.key} value={field} disabled={used}>
											<span className="truncate">{field.label}</span>{" "}
											<span className="truncate font-mono text-muted-foreground text-xs">
												{field.key}
											</span>
											{kind && (
												<span className="ms-auto shrink-0 whitespace-nowrap text-muted-foreground text-xs">
													{kind}
												</span>
											)}
										</ComboboxItem>
									);
								}}
							</ComboboxCollection>
						</ComboboxGroup>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}
