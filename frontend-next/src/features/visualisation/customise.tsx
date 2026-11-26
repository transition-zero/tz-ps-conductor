import { useLingui } from "@lingui/react/macro";
import type {
	ComponentTypeDescription,
	ComponentTypeSummary,
	GroupedValues,
	MeasureDescription,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, type Ref, useId, useMemo } from "react";
import { RESOLUTION_NAMES, resolutionsFor } from "@/components/chart";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel } from "@/features/networks/utils";
import {
	AGGREGATES,
	type ChartSettings,
	divides,
	groupingsOf,
	isCustomised,
	plainAttribute,
	type ValueChoice,
	type ValueGroup,
	valueChoices,
} from "@/features/visualisation/utils";
import { Button } from "@/ui/button";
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
	ChartColumn,
	Clock,
	Grid2x2,
	Hash,
	Layers,
	Palette,
	RotateCcw,
	Sigma,
	SlidersHorizontal,
} from "@/ui/icons";
import { Label } from "@/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";

export interface CustomiseCatalogue {
	// The types the network holds components of.
	types: readonly ComponentTypeSummary[];
	descriptions: readonly ComponentTypeDescription[];
	// The measures the server keeps; empty where it keeps none.
	measures: readonly MeasureDescription[];
}

export interface CustomiseProps {
	settings: ChartSettings;
	catalogue: CustomiseCatalogue;
	network: Network;
	// The card's last answer, which tells whether another formula varies over time and
	// which types it spans.
	answer: GroupedValues | undefined;
	onChange: (change: Partial<ChartSettings>) => void;
	onReset: () => void;
	onWriteFormula?: () => void;
	defaultOpen?: boolean;
	triggerRef?: Ref<HTMLButtonElement>;
}

const NONE = "";
const FORMULA = "ƒ";
const TRIGGER = "w-full";

export function Customise({
	settings,
	catalogue,
	network,
	answer,
	onChange,
	onReset,
	onWriteFormula,
	defaultOpen,
	triggerRef,
}: CustomiseProps) {
	const { t, i18n } = useLingui();
	const id = useId();
	const groupLabels = useGroupLabels();
	const solved = network.results_run_id != null;
	const { value, x, colour, facet } = settings;
	const choices = useMemo(
		() =>
			valueChoices(
				i18n,
				groupLabels,
				settings.componentType,
				catalogue.descriptions,
				catalogue.measures,
				network.derived_values ?? [],
				solved,
			),
		[
			i18n,
			groupLabels,
			settings.componentType,
			catalogue,
			network.derived_values,
			solved,
		],
	);
	const picked = choices
		.flatMap(({ items }) => items)
		.find(({ formula }) => formula.expression === value?.expression);
	const answered =
		answer?.expression === value?.expression ? answer : undefined;
	const types =
		answered && answered.component_types.length > 1
			? answered.component_types
			: [settings.componentType];
	const groupings = groupingsOf(i18n, types, catalogue.descriptions);
	const overTime =
		picked?.overTime ?? answered?.varies_over_time ?? x === "time";
	const none = { value: NONE, label: t`None` };
	const xItems = [
		...(overTime ? [{ value: "time", label: t`Time` }] : []),
		...groupings.map(({ key, label }) => ({ value: key, label })),
	];
	const colourItems = [
		none,
		...xItems.filter((item) => item.value !== "time"),
	].filter((item) => item.value !== x);
	const facetItems = colourItems.filter((item) => item.value !== colour);
	const typeItems = catalogue.types.map((type) => ({
		value: type.component_type,
		label: typeLabel(type.url_token),
		glyph: type.display.glyph,
	}));
	const aggregateItems = Object.entries(AGGREGATES).map(([key, label]) => ({
		value: key,
		label: i18n._(label),
	}));
	const resolutionItems = [
		{ value: "automatic", label: t`Automatic` },
		...resolutionsFor(network.timesteps ?? [], settings.window).map(
			(resolution) => ({
				value: resolution,
				label: i18n._(RESOLUTION_NAMES[resolution]),
			}),
		),
	];
	const chartTypes = [
		{ value: "bar", label: t`Bar` },
		{ value: "column", label: t`Column` },
		{ value: "stacked-column", label: t`Stacked column` },
		{ value: "pie", label: t`Pie` },
		{ value: "line", label: t`Line` },
		{ value: "area", label: t`Area` },
		{ value: "stacked-area", label: t`Stacked area` },
		{ value: "stacked-line", label: t`Stacked line` },
	] as const;

	const onX = (next: string) =>
		onChange({
			x: next,
			colour: colour === next ? null : colour,
			facet: facet === next ? null : facet,
		});
	const onValue = (choice: ValueChoice) =>
		onChange({
			value: choice.formula,
			result: choice.result,
			...(x === "time" &&
				choice.overTime === false && {
					x: "component",
					colour: colour === "component" ? null : colour,
					facet: facet === "component" ? null : facet,
				}),
		});
	const customised = isCustomised(settings);

	return (
		<Popover defaultOpen={defaultOpen}>
			<PopoverTrigger
				ref={triggerRef}
				render={
					<Button
						variant="ghost"
						size="sm"
						aria-label={
							customised ? t`Customise, changed from its preset` : undefined
						}
					/>
				}
			>
				<SlidersHorizontal />
				{t`Customise`}
				{customised && (
					<span aria-hidden className="size-1.5 rounded-full bg-primary" />
				)}
			</PopoverTrigger>
			<PopoverContent
				align="end"
				className="w-72 gap-3 p-3"
				aria-label={t`Customise`}
			>
				<CustomiseOption
					id={`${id}-component`}
					icon={<Layers />}
					label={t`Component`}
				>
					<Select
						value={settings.componentType}
						items={typeItems}
						onValueChange={(next: string | null) => {
							if (next === null || next === settings.componentType) return;
							onChange({
								componentType: next,
								value: null,
								result: false,
								x: "component",
								colour: null,
								facet: null,
								aggregate: "sum",
								resolution: "automatic",
								type: "column",
								window: null,
								xLimit: "largest",
							});
						}}
					>
						<SelectTrigger id={`${id}-component`} className={TRIGGER}>
							<SelectValue>
								{(type: string) => {
									const item = typeItems.find(({ value }) => value === type);
									return (
										item && (
											<>
												<ComponentGlyph glyph={item.glyph} />
												{item.label}
											</>
										)
									);
								}}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{typeItems.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									<ComponentGlyph glyph={item.glyph} />
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</CustomiseOption>
				<CustomiseOption id={`${id}-value`} icon={<Hash />} label={t`Value`}>
					<CustomiseValue
						id={`${id}-value`}
						choices={choices}
						picked={picked}
						onPick={onValue}
						onWriteFormula={onWriteFormula}
					>
						{value && (
							<>
								{plainAttribute(value.expression) === undefined && (
									<span className="text-primary italic">{FORMULA}</span>
								)}
								<span className="truncate">{value.name}</span>
								{value.unit && (
									<span className="text-muted-foreground">· {value.unit}</span>
								)}
							</>
						)}
					</CustomiseValue>
					{value && plainAttribute(value.expression) === undefined && (
						<p
							className="truncate font-mono text-muted-foreground text-xs"
							title={value.expression}
						>
							{value.expression}
						</p>
					)}
				</CustomiseOption>
				{value && (
					<>
						<CustomiseSelect
							id={`${id}-x`}
							icon={<ChartColumn />}
							label={t`X axis`}
							value={x}
							items={xItems}
							onChange={onX}
						/>
						<CustomiseSelect
							id={`${id}-colour`}
							icon={<Palette />}
							label={t`Colour by`}
							value={colour ?? NONE}
							items={colourItems}
							onChange={(next) =>
								onChange({
									colour: next === NONE ? null : next,
									facet: facet === next ? null : facet,
								})
							}
						/>
						<CustomiseSelect
							id={`${id}-facet`}
							icon={<Grid2x2 />}
							label={t`Facet by`}
							value={facet ?? NONE}
							items={facetItems}
							onChange={(next) =>
								onChange({ facet: next === NONE ? null : next })
							}
						/>
						<CustomiseSelect
							id={`${id}-aggregate`}
							icon={<Sigma />}
							label={t`Aggregation`}
							value={settings.aggregate}
							items={aggregateItems}
							onChange={(next) =>
								onChange({ aggregate: next as ChartSettings["aggregate"] })
							}
						>
							{divides(value.expression) && (
								<p className="text-muted-foreground text-xs">
									{t`Combines each component's ratio, not the ratio of the totals.`}
								</p>
							)}
						</CustomiseSelect>
						{x === "time" && (
							<CustomiseSelect
								id={`${id}-resolution`}
								icon={<Clock />}
								label={t`Time resolution`}
								value={settings.resolution}
								items={resolutionItems}
								onChange={(next) =>
									onChange({
										resolution: next as ChartSettings["resolution"],
									})
								}
							/>
						)}
						<CustomiseSelect
							id={`${id}-type`}
							icon={<ChartColumn />}
							label={t`Chart type`}
							value={settings.type}
							items={chartTypes}
							onChange={(next) =>
								onChange({ type: next as ChartSettings["type"] })
							}
						/>
					</>
				)}
				{settings.preset !== null && (
					<div className="-mx-3 -mb-3 flex justify-end border-t px-3 py-2">
						<Button variant="ghost" size="sm" onClick={onReset}>
							<RotateCcw />
							{t`Reset to preset`}
						</Button>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}

function CustomiseOption({
	id,
	icon,
	label,
	children,
}: {
	id: string;
	icon: ReactNode;
	label: string;
	children: ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1.5">
			<Label
				htmlFor={id}
				className="flex items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:text-muted-foreground"
			>
				{icon}
				{label}
			</Label>
			{children}
		</div>
	);
}

function CustomiseSelect({
	id,
	icon,
	label,
	value,
	items,
	onChange,
	children,
}: {
	id: string;
	icon: ReactNode;
	label: string;
	value: string;
	items: readonly { value: string; label: string }[];
	onChange: (value: string) => void;
	children?: ReactNode;
}) {
	return (
		<CustomiseOption id={id} icon={icon} label={label}>
			<Select
				value={value}
				items={items}
				onValueChange={(next: string | null) => {
					if (next !== null && next !== value) onChange(next);
				}}
			>
				<SelectTrigger id={id} className={TRIGGER}>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{children}
		</CustomiseOption>
	);
}

function CustomiseValue({
	id,
	choices,
	picked,
	onPick,
	onWriteFormula,
	children,
}: {
	id: string;
	choices: ValueGroup[];
	picked: ValueChoice | undefined;
	onPick: (choice: ValueChoice) => void;
	onWriteFormula?: () => void;
	children: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<Combobox<ValueChoice>
			items={choices}
			value={picked ?? null}
			itemToStringLabel={(choice) => choice.label}
			isItemEqualToValue={(a, b) =>
				a.formula.expression === b.formula.expression
			}
			onValueChange={(choice) => {
				if (choice) onPick(choice);
			}}
		>
			<ComboboxTrigger
				id={id}
				className="flex h-7.5 w-full items-center gap-1.5 rounded-md border border-input bg-card ps-2.5 pe-2 text-start text-sm outline-none hover:border-foreground-faint focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 [&>svg:last-child]:ms-auto"
			>
				{children}
			</ComboboxTrigger>
			<ComboboxContent className="min-w-72">
				<ComboboxInput
					showTrigger={false}
					placeholder={t`Search values`}
					aria-label={t`Search values`}
				/>
				<ComboboxEmpty>{t`No value matches.`}</ComboboxEmpty>
				<ComboboxList>
					{(group: ValueGroup) => (
						<ComboboxGroup key={group.value} items={group.items}>
							<ComboboxLabel>{group.value}</ComboboxLabel>
							<ComboboxCollection>
								{(choice: ValueChoice) => (
									<ComboboxItem key={choice.formula.expression} value={choice}>
										<span className="truncate">{choice.label}</span>
										{choice.formula.unit && (
											<span className="text-muted-foreground">
												· {choice.formula.unit}
											</span>
										)}
									</ComboboxItem>
								)}
							</ComboboxCollection>
						</ComboboxGroup>
					)}
				</ComboboxList>
				{onWriteFormula && (
					<div className="border-t p-1">
						<Button
							variant="ghost"
							size="sm"
							className="w-full justify-start"
							onClick={onWriteFormula}
						>
							<span className="text-primary italic">{FORMULA}</span>
							{t`Write a formula…`}
						</Button>
					</div>
				)}
			</ComboboxContent>
		</Combobox>
	);
}
