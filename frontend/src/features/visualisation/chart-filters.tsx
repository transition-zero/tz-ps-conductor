import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type {
	FilterConditionOperator,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { Fragment, type ReactElement, useId } from "react";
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
import {
	answeredNumber,
	type ChartSettings,
} from "@/features/visualisation/utils";
import { countQueryOptions } from "@/features/visualisation/values-query";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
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
}

/** Customise's Filters tab: the card's rows, how they join, and how many they keep. */
export function ChartFilters({
	network,
	settings,
	descriptions,
	carriers,
	typeNoun,
	readOnly,
	onChange,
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
				<ChartFiltersMatch
					network={network}
					settings={settings}
					typeNoun={typeNoun}
				/>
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
						{index > 0 && (
							<div className="-my-1 flex items-center gap-2">
								<span className="h-px w-3 bg-border" />
								<Button
									variant="outline"
									size="xs"
									className="rounded-full"
									disabled={readOnly}
									onClick={() =>
										set({ match: match === "all" ? "any" : "all" })
									}
								>
									{match === "all" ? t`and` : t`or`}
								</Button>
								<span className="h-px flex-1 bg-border" />
							</div>
						)}
						<ChartFiltersRow
							network={network}
							settings={settings}
							condition={condition}
							field={field}
							groups={groups}
							taken={taken(condition.id)}
							carriers={carriers}
							typeNoun={typeNoun}
							readOnly={readOnly}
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
				trigger={
					<Button
						variant="outline"
						className="self-start border-dashed"
						data-add-filter
					>
						<PlusIcon />
						{t`Add filter`}
					</Button>
				}
				onPick={(field) =>
					set({
						conditions: [
							...conditions,
							{ id: crypto.randomUUID(), ...startOn(field) },
						],
					})
				}
			/>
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
	const total = useQuery(countQueryOptions(project, name, network, every));
	const kept = useQuery({
		...countQueryOptions(
			project,
			name,
			network,
			valueFilter(settings, network.framework) ?? every,
		),
		placeholderData: keepPreviousData,
	});
	const count = (answer: typeof total.data) =>
		answer && answeredNumber(answer.series[0]?.values[0] ?? null);
	const n = count(kept.data);
	const m = count(total.data);
	if (n == null || m == null) return <span />;
	const of = i18n.number(m);
	return (
		<p className="text-muted-foreground text-sm">
			<strong className="font-semibold text-base text-foreground tabular-nums">
				{i18n.number(n)}
			</strong>{" "}
			{t`of ${of} ${typeNoun}`}
		</p>
	);
}

function ChartFiltersRow({
	network,
	settings,
	condition,
	field,
	groups,
	taken,
	carriers,
	typeNoun,
	readOnly,
	onChange,
	onField,
	onRemove,
}: {
	network: Network;
	settings: ChartSettings;
	condition: ChartFilterCondition;
	field: FilterField | undefined;
	groups: FilterFieldGroup[];
	taken: ReadonlySet<string>;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	typeNoun: string;
	readOnly: boolean;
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
	const applied = isApplied(condition);
	const locked = readOnly || field === undefined;
	return (
		<div className="flex flex-col gap-2 rounded-lg border p-2">
			<div className="flex min-w-0 items-center gap-2">
				<ChartFiltersAttributes
					groups={groups}
					type={settings.componentType}
					taken={taken}
					disabled={readOnly}
					tip={`${label} ${shown.key}`}
					trigger={
						<Button
							variant="outline"
							className="min-w-0 flex-1 justify-start font-normal"
						>
							<span className="min-w-0 truncate">{label}</span>{" "}
							{/* The key takes only the room the label leaves. */}
							<span className="w-0 min-w-0 flex-1 truncate text-start font-mono text-muted-foreground text-xs">
								{shown.key}
							</span>
							<ChevronDownIcon className="text-muted-foreground" />
						</Button>
					}
					onPick={onField}
				/>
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
						value={typed}
						onChange={(event) => {
							const next = event.target.value;
							if (TYPED.test(next))
								onChange({ values: next === "" ? [] : [next] });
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
				<p className="text-warning-text text-xs">
					{t`Not applied until you choose at least one ${noun}`}
				</p>
			)}
			{shown.kind === "bool" && condition.values.length === 0 && (
				<p className="text-warning-text text-xs">
					{t`Not applied until you choose Yes or No`}
				</p>
			)}
			{shown.kind === "number" && !applied && (
				<p
					id={`${condition.id}-unapplied`}
					className="text-warning-text text-xs"
				>
					{t`Not applied until you enter a number`}
				</p>
			)}
		</div>
	);
}

function ChartFiltersOperator({
	label,
	kind,
	operator,
	disabled,
	onChange,
}: {
	label: string;
	kind: "text" | "number";
	operator: FilterConditionOperator;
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
	disabled,
	tip,
	trigger,
	onPick,
}: {
	groups: FilterFieldGroup[];
	type: string;
	taken: ReadonlySet<string>;
	disabled: boolean;
	// The whole label and key, which the trigger may cut short.
	tip?: string;
	trigger: ReactElement;
	onPick: (field: FilterField) => void;
}) {
	const { t } = useLingui();
	return (
		<DropdownMenu>
			<Tooltip disabled={tip === undefined}>
				<TooltipTrigger
					render={<DropdownMenuTrigger disabled={disabled} render={trigger} />}
				/>
				<TooltipContent>{tip}</TooltipContent>
			</Tooltip>
			<DropdownMenuContent className="w-80">
				{groups.map(({ through, fields }) => (
					<DropdownMenuGroup key={through ?? ""}>
						<DropdownMenuLabel>
							{through === null ? type : t`Through its ${through}`}
						</DropdownMenuLabel>
						{fields.map((field) => {
							// A number can take a lower and an upper bound.
							const used = field.kind !== "number" && taken.has(field.key);
							const unit = field.unit;
							return (
								<DropdownMenuItem
									key={field.key}
									disabled={used}
									className="gap-2"
									onClick={() => onPick(field)}
								>
									<span>{field.label}</span>{" "}
									<span className="font-mono text-muted-foreground text-xs">
										{field.key}
									</span>
									<span className="ms-auto text-muted-foreground text-xs">
										{used
											? t`In use`
											: field.kind === "bool"
												? t`yes / no`
												: field.kind === "number"
													? unit
														? t`number · ${unit}`
														: t`number`
													: ""}
									</span>
								</DropdownMenuItem>
							);
						})}
					</DropdownMenuGroup>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
