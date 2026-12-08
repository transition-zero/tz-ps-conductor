import type { I18n } from "@lingui/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import type { Shape } from "@tz-ps-conductor/sdk/expressions/check";
import { namedReferences } from "@tz-ps-conductor/sdk/expressions/names";
import type {
	ComponentTypeDescription,
	ComponentTypeSummary,
	GroupedValues,
	MeasureDescription,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	type KeyboardEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type ChartWindow,
	RESOLUTION_NAMES,
	type Resolution,
	resolutionsFor,
} from "@/components/chart";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { ExpressionEditor } from "@/features/expressions/expression-editor";
import { networkPreview } from "@/features/expressions/preview";
import { FloatingField } from "@/features/forms/floating-field";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel, typeNounOne, typePlural } from "@/features/networks/utils";
import type { ChartPreset } from "@/features/visualisation/cards";
import { ChartFilters } from "@/features/visualisation/chart-filters";
import {
	APPLIED_TINT,
	HEADER_LABEL,
	HEADER_TOGGLE,
} from "@/features/visualisation/constants";
import {
	appliedConditions,
	unfilterable,
} from "@/features/visualisation/filters";
import { useFormulaCheck } from "@/features/visualisation/use-formula-check";
import {
	AGGREGATES,
	authored,
	type ChartSettings,
	divides,
	type Formula,
	formulaChoice,
	groupingsOf,
	isCustomised,
	measureId,
	nameOf,
	plainAttribute,
	readsResults,
	shapeOf,
	sharedValueChoices,
	typesRead,
	type ValueChoice,
	type ValueGroup,
	valueChoices,
	writtenFormula,
} from "@/features/visualisation/utils";
import { cn } from "@/lib/utils";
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
	AreaChart,
	BarChart3,
	BarChartHorizontal,
	Blocks,
	ChartColumnStacked,
	ChartPie,
	ChevronLeftIcon,
	ChevronRightIcon,
	Clock3,
	CustomAxisIcon,
	CustomSwatchesIcon,
	Grid2x2,
	Hash,
	LineChart,
	PanelRightCloseIcon,
	RotateCcw,
	Sigma,
	SlidersHorizontal,
} from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

export interface CustomiseCatalogue {
	// The types the network holds components of.
	types: readonly ComponentTypeSummary[];
	// Every type the framework describes.
	framework: readonly ComponentTypeSummary[];
	descriptions: readonly ComponentTypeDescription[];
	// The types the held types reference but the network holds none of, for filters
	// through a reference.
	referenced: readonly ComponentTypeDescription[];
	// The measures and built-ins the server can read; no measure where it keeps none.
	measures: readonly MeasureDescription[];
	builtIns: ReadonlySet<string>;
	// The framework's chart presets, for a preset card's title and Reset to preset.
	presets: readonly ChartPreset[];
}

export interface CustomiseProps {
	settings: ChartSettings;
	catalogue: CustomiseCatalogue;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	network: Network;
	window: ChartWindow | null;
	// The card's answer to these settings, which tells the time and types of a formula
	// the list does not hold.
	answer: GroupedValues | undefined;
	onChange: (change: Partial<ChartSettings>) => void;
	// Undefined where the card cannot be reset, as an earlier version holding rows.
	onReset?: () => void;
	readOnly?: boolean;
	tab: CustomiseTab;
	onTab: (tab: CustomiseTab) => void;
	// Hides the panel, leaving the card in full view.
	onHide: () => void;
	// Each change is an Add a filter, which takes the focus to the Add filter field.
	filtersAsked?: number;
}

const NONE = "";
const FORMULA = "ƒ";

// What picking `choice` from the Value list changes: the groupings it no longer offers go.
function valueChange(
	i18n: I18n,
	settings: ChartSettings,
	descriptions: readonly ComponentTypeDescription[],
	solved: boolean,
	choice: ValueChoice,
): Partial<ChartSettings> {
	const { x, colour, facet } = settings;
	const pie = settings.type === "pie";
	// A pie needs a grouping; without one the value takes its shape's own chart.
	const asPie = pie && choice.shape.components;
	const groupings = choice.shape.components
		? groupingsOf(i18n, choice.types, descriptions, solved).map(
				({ key }) => key,
			)
		: [];
	const groups = new Set(groupings);
	// The chart system draws a pie's slices from a grouping on its x axis alone.
	const offered = asPie
		? groupings
		: [...(choice.shape.time ? ["time"] : []), ...groupings, NONE];
	// A dropped axis falls to None, or to Time for a value over time.
	const nextX = offered.includes(x)
		? x
		: asPie
			? groups.has("component")
				? "component"
				: (offered[0] ?? NONE)
			: choice.shape.time
				? "time"
				: NONE;
	const kept = (key: string | null) =>
		key !== null && key !== nextX && groups.has(key) ? key : null;
	return {
		value: choice.formula,
		result: choice.result,
		x: nextX,
		colour: kept(colour),
		facet: kept(facet),
		...(pie && !asPie && { type: choice.shape.time ? "line" : "column" }),
	};
}

export function CustomisePanel(props: CustomiseProps) {
	const { t, i18n } = useLingui();
	const { settings, catalogue, network, readOnly = false, onChange } = props;
	const solved = network.results_run_id != null;
	const onApplyFormula = (expression: string, named: string, unit: string) => {
		const formula = writtenFormula(expression, named, unit);
		// Only the same bare measure call can still be read across the ticked types.
		const across =
			expression.trim() === settings.value?.expression.trim()
				? settings.componentTypes
				: undefined;
		const found = formulaChoice(
			formula,
			catalogue.descriptions,
			catalogue.measures,
			catalogue.builtIns,
		);
		const choice = found
			? { ...found, types: across ? [...across] : found.types }
			: {
					label: formula.name,
					formula,
					result: readsResults(formula.expression, catalogue.descriptions),
					types: [settings.componentType],
					shape: { components: true, time: settings.x === "time" },
				};
		// A formula over one other type the network holds moves the card to it.
		const [only, ...more] = choice.types;
		const moved =
			only !== undefined &&
			more.length === 0 &&
			only !== settings.componentType &&
			catalogue.types.some(({ component_type }) => component_type === only);
		onChange({
			...valueChange(i18n, settings, catalogue.descriptions, solved, choice),
			componentTypes: across,
			...(moved && { componentType: only }),
		});
	};
	const refusal = (expression: string) =>
		!solved &&
		// A type the catalogue lacks may be read for its results alone.
		(readsResults(expression, catalogue.descriptions) ||
			namedReferences(expression).some(
				({ type }) =>
					!catalogue.descriptions.some(
						({ component_type }) => component_type === type.name,
					),
			))
			? t`Reads results; solve this version first.`
			: undefined;
	return (
		<CustomiseOptions
			{...props}
			onApplyFormula={readOnly ? undefined : onApplyFormula}
			refusal={refusal}
		/>
	);
}

/** The card header's Customise, which opens the card's editor. */
export function CustomiseButton({
	settings,
	catalogue,
	network,
	folded = false,
	className,
	triggerRef,
	onClick,
}: {
	settings: ChartSettings;
	catalogue: CustomiseCatalogue;
	network: Network;
	// The card is too narrow for the label, so its tooltip names it.
	folded?: boolean;
	className?: string;
	triggerRef?: RefObject<HTMLButtonElement | null>;
	onClick: () => void;
}) {
	const { t } = useLingui();
	const customised = isCustomised(settings, catalogue.presets);
	const filters = appliedConditions(settings, network.framework).length;
	const on =
		filters > 0
			? plural(filters, { one: "# filter on", other: "# filters on" })
			: undefined;
	return (
		<Tooltip disabled={!folded && !on}>
			<TooltipTrigger
				render={
					<button
						type="button"
						ref={triggerRef}
						onClick={onClick}
						aria-label={
							customised && on
								? t`Customise, changed from its preset, ${on}`
								: customised
									? t`Customise, changed from its preset`
									: on
										? t`Customise, ${on}`
										: undefined
						}
						className={cn(HEADER_TOGGLE, className)}
					/>
				}
			>
				<SlidersHorizontal />
				<span className={HEADER_LABEL}>{t`Customise`}</span>
				{(customised || on) && (
					<span
						aria-hidden
						className="size-1.5 rounded-full bg-primary @max-2xl:absolute @max-2xl:end-0.5 @max-2xl:top-0.5 @max-2xl:ring-2 @max-2xl:ring-card"
					/>
				)}
			</TooltipTrigger>
			<TooltipContent>
				{customised && on
					? t`Customise · changed from preset · ${on}`
					: customised
						? t`Customise · changed from preset`
						: on
							? t`Customise · ${on}`
							: t`Customise`}
			</TooltipContent>
		</Tooltip>
	);
}

// Line breaks only: spaces inside a quoted name tell components apart.
const oneLine = (expression: string) =>
	expression.replace(/\s*\n\s*/g, " ").trim();

/** The name a person gave a written formula; empty where it is named by its text. */
const givenName = (formula: Formula) =>
	authored(formula) && formula.name !== oneLine(formula.expression)
		? formula.name
		: "";

export type CustomiseTab = "chart" | "filters";

interface CustomiseOptionsProps extends CustomiseProps {
	tab: CustomiseTab;
	onTab: (tab: CustomiseTab) => void;
	// Undefined on an earlier version, whose formula is only read.
	onApplyFormula?: (expression: string, name: string, unit: string) => void;
	refusal: (expression: string) => string | undefined;
}

function CustomiseOptions({
	settings,
	tab,
	onTab,
	catalogue,
	carriers,
	network,
	window,
	answer,
	onChange,
	onReset,
	onApplyFormula,
	refusal,
	readOnly = false,
	onHide,
	filtersAsked = 0,
}: CustomiseOptionsProps) {
	const { t, i18n } = useLingui();
	const id = useId();
	const [writing, setWriting] = useState<string>();
	const [naming, setNaming] = useState("");
	const [unitOf, setUnitOf] = useState("");
	// Each open starts a fresh draft, even a second Write a formula… in a row.
	const [session, setSession] = useState(0);
	// Leaving the formula unmounts the focused box, so focus goes back to what opened it:
	// Edit formula, or the Value list for Write a formula… and for Apply.
	const opener = useRef(`${id}-value`);
	const openFormula = (
		expression: string,
		from: string,
		name = "",
		unit = "",
	) => {
		opener.current = from;
		setSession((count) => count + 1);
		setWriting(expression);
		setNaming(name);
		setUnitOf(unit);
	};
	const closing = useRef(false);
	const closeFormula = () => {
		closing.current = true;
		setWriting(undefined);
	};
	useEffect(() => {
		if (writing !== undefined || !closing.current) return;
		closing.current = false;
		document.getElementById(opener.current)?.focus();
	}, [writing]);
	// Apply tints the Value row for a moment, to show where the formula landed.
	// A count, so a second Apply inside the tint restarts it.
	const [applied, setApplied] = useState(0);
	useEffect(() => {
		if (applied === 0) return;
		const timer = setTimeout(() => setApplied(0), APPLIED_TINT);
		return () => clearTimeout(timer);
	}, [applied]);
	const groupLabels = useGroupLabels();
	const { value, x, colour, facet } = settings;
	// A draft belongs to the value it opened on; another component or a reset drops it.
	const owner = `${settings.componentType}/${value?.id ?? ""}`;
	const [draftOwner, setDraftOwner] = useState(owner);
	if (draftOwner !== owner) {
		setDraftOwner(owner);
		if (writing !== undefined) closing.current = true;
		setWriting(undefined);
	}
	const tabsRef = useRef<HTMLDivElement>(null);
	// The panel opens with focus on its first field, or on Add a filter on that tab.
	const opening = useRef(tab);
	useEffect(() => {
		tabsRef.current
			?.querySelector<HTMLElement>(
				opening.current === "filters" ? "[data-add-filter]" : "[role=combobox]",
			)
			?.focus();
	}, []);
	// The Filters tab arrives through the address, after the ask.
	const answered = useRef(0);
	useEffect(() => {
		if (filtersAsked === answered.current || tab !== "filters") return;
		answered.current = filtersAsked;
		tabsRef.current?.querySelector<HTMLElement>("[data-add-filter]")?.focus();
	}, [filtersAsked, tab]);
	const solved = network.results_run_id != null;
	const unfit = unfilterable(settings, network.framework);
	const filterable = unfit === undefined;
	const token = catalogue.types.find(
		({ component_type }) => component_type === settings.componentType,
	)?.url_token;
	const one =
		(token && typeNounOne(token)) ?? settings.componentType.toLocaleLowerCase();
	const why =
		unfit === "value"
			? t`Choose a value first.`
			: unfit === "named"
				? t`Filters need a value that reads every ${one}, not one named component.`
				: t`Filters need a chart of one component type.`;
	const filters = appliedConditions(settings, network.framework).length;
	const typeNoun = typePlural(catalogue.framework, settings.componentType);
	const ticked =
		settings.componentTypes ??
		(settings.componentType === "" ? [] : [settings.componentType]);
	const choicesOf = (types: readonly string[]) =>
		types.length > 1
			? sharedValueChoices(
					i18n,
					types,
					catalogue.descriptions,
					catalogue.measures,
					solved,
				)
			: valueChoices(
					i18n,
					groupLabels,
					types[0] ?? "",
					catalogue.descriptions,
					catalogue.measures,
					catalogue.builtIns,
					network.derived_values ?? [],
					solved,
					catalogue.presets,
				);
	const choices = choicesOf(ticked);
	const picked = choices
		.flatMap(({ items }) => items)
		.find(({ formula }) => formula.id === value?.id);
	// A statistic edited since the card saved it is read from the formula the card holds.
	const current =
		picked?.formula.expression === value?.expression ? picked : undefined;
	const none = { value: NONE, label: t`None` };
	const pie = settings.type === "pie";
	const axesOf = (shape: Shape, types: readonly string[], asPie = pie) => {
		const groupings = shape.components
			? groupingsOf(i18n, types, catalogue.descriptions, solved).map(
					({ key, label }) => ({ value: key, label }),
				)
			: [];
		return {
			// The chart system draws a pie's slices from a grouping on its x axis alone.
			x: asPie
				? groupings
				: [
						...(shape.time ? [{ value: "time", label: t`Time` }] : []),
						...groupings,
						none,
					],
			groupings,
		};
	};
	const axes = axesOf(
		current?.shape ??
			(value &&
				shapeOf(
					value.expression,
					catalogue.descriptions,
					catalogue.measures,
					catalogue.builtIns,
				)) ?? {
				components: true,
				time: answer?.varies_over_time ?? x === "time",
			},
		settings.componentTypes ??
			(answer?.component_types.length
				? answer.component_types
				: value && ticked.length === 1
					? typesRead(value.expression)
					: ticked),
	);
	const eligible = resolutionsFor(network.timesteps ?? [], window);
	const colourItems = [none, ...axes.groupings].filter(
		(item) => item.value === NONE || item.value !== x,
	);
	const facetItems = colourItems.filter(
		(item) => item.value === NONE || item.value !== colour,
	);

	const onX = (next: string) =>
		onChange({
			x: next,
			colour: colour === next ? null : colour,
			facet: facet === next ? null : facet,
		});
	const onTypes = (next: string[]) => {
		const types = catalogue.types
			.map(({ component_type }) => component_type)
			.filter((type) => next.includes(type));
		const [first = "", ...more] = types;
		const measure =
			value?.id.startsWith("measure:") &&
			measureId(value.expression.split("(")[0] ?? "", types);
		const kept = choicesOf(types)
			.flatMap(({ items }) => items)
			.find(
				({ formula }) => formula.id === value?.id || formula.id === measure,
			);
		onChange({
			componentType: first,
			componentTypes: more.length > 0 ? types : undefined,
			...(kept
				? valueChange(i18n, settings, catalogue.descriptions, solved, kept)
				: {
						value: null,
						result: false,
						x: ticked.length === 0 ? "component" : x,
					}),
		});
	};
	const onValue = (choice: ValueChoice) =>
		onChange(
			valueChange(i18n, settings, catalogue.descriptions, solved, choice),
		);

	// A formula draft stays mounted, hidden, while Add a filter shows the Filters tab.
	const formula = writing !== undefined && (
		<div className={tab === "filters" ? "hidden" : "contents"}>
			<CustomiseFormula
				key={session}
				onHide={onHide}
				visible={tab === "chart"}
				network={network}
				initial={writing}
				initialName={naming}
				initialUnit={unitOf}
				refusal={refusal}
				onApply={
					onApplyFormula &&
					((expression, name, unit) => {
						opener.current = `${id}-value`;
						closeFormula();
						if (expression !== writing || name !== naming || unit !== unitOf)
							onApplyFormula(expression, name, unit);
						setApplied((count) => count + 1);
					})
				}
				onClose={closeFormula}
			/>
		</div>
	);
	if (writing !== undefined && tab === "chart") return <>{formula}</>;
	const chartForm = (
		<ScrollArea className="h-full">
			<div className="flex flex-col gap-3.5 p-4">
				<CustomiseSelect
					id={`${id}-component`}
					icon={<Blocks />}
					label={t`Component`}
					hint={t`Pick several types to chart a measure they share`}
					value={ticked}
					items={catalogue.types.map((type) => ({
						value: type.component_type,
						label: typeLabel(type.url_token),
						glyph: type.display.glyph,
						// Another type would clear the rows an earlier version cannot change.
						disabled:
							readOnly &&
							settings.filter.conditions.length > 0 &&
							type.component_type !== settings.componentType,
					}))}
					onChange={onTypes}
				/>
				<CustomiseOption
					id={`${id}-value`}
					icon={<Hash />}
					label={t`Value`}
					className={cn(
						"-mx-2 -my-1.5 rounded-lg px-2 py-1.5 transition-colors duration-300",
						applied > 0 && "bg-brand-soft",
					)}
				>
					<CustomiseValue
						id={`${id}-value`}
						choices={choices}
						picked={picked}
						onPick={onValue}
						onWriteFormula={
							onApplyFormula && (() => openFormula("", `${id}-value`))
						}
					>
						{value && (
							<>
								{plainAttribute(value.expression) === undefined && (
									<span className="text-primary italic">{FORMULA}</span>
								)}
								<span
									className={cn(
										"truncate",
										!current &&
											plainAttribute(value.expression) === undefined &&
											"font-mono text-xs",
									)}
									title={
										plainAttribute(value.expression) === undefined ||
										authored(value)
											? value.expression
											: undefined
									}
								>
									{current?.label ?? nameOf(i18n, value)}
								</span>
								{(value.unit ?? current?.formula.unit ?? answer?.unit) && (
									<span className="shrink-0 text-muted-foreground">
										· {value.unit ?? current?.formula.unit ?? answer?.unit}
									</span>
								)}
							</>
						)}
					</CustomiseValue>
					{value &&
						(plainAttribute(value.expression) === undefined ||
							authored(value)) && (
							<Button
								variant="ghost"
								size="xs"
								className="self-end"
								id={`${id}-edit`}
								onClick={() =>
									openFormula(
										value.expression,
										`${id}-edit`,
										givenName(value),
										// A built-in's unit is not a person's, so an edit takes the one worked out.
										authored(value) || value.id.startsWith("statistic:")
											? (value.unit ?? "")
											: "",
									)
								}
							>
								{readOnly ? t`View formula` : t`Edit formula`}
								<ChevronRightIcon data-icon="inline-end" />
							</Button>
						)}
				</CustomiseOption>
				{value && (
					<>
						<CustomiseSelect
							id={`${id}-x`}
							icon={<CustomAxisIcon />}
							label={t`X axis`}
							value={x}
							items={axes.x}
							onChange={onX}
						/>
						{!pie && (
							<>
								<CustomiseSelect
									id={`${id}-colour`}
									icon={<CustomSwatchesIcon />}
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
							</>
						)}
						<CustomiseSelect
							id={`${id}-aggregate`}
							icon={<Sigma />}
							label={t`Aggregation`}
							value={settings.aggregate}
							items={Object.entries(AGGREGATES).map(([key, label]) => ({
								value: key,
								label: i18n._(label),
							}))}
							onChange={(next) =>
								onChange({
									aggregate: next as ChartSettings["aggregate"],
								})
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
								icon={<Clock3 />}
								label={t`Time resolution`}
								value={settings.resolution}
								// The resolution held stays in view when the window rules it out.
								items={(Object.keys(RESOLUTION_NAMES) as Resolution[]).flatMap(
									(resolution) =>
										eligible.includes(resolution) ||
										resolution === settings.resolution
											? [
													{
														value: resolution,
														label: i18n._(RESOLUTION_NAMES[resolution]),
														disabled: !eligible.includes(resolution),
													},
												]
											: [],
								)}
								onChange={(next) =>
									onChange({
										resolution: next as ChartSettings["resolution"],
									})
								}
							/>
						)}
						<CustomiseSelect
							id={`${id}-type`}
							icon={<BarChart3 />}
							label={t`Chart type`}
							value={settings.type}
							items={[
								{
									value: "bar",
									label: t`Bar`,
									icon: <BarChartHorizontal />,
								},
								{
									value: "column",
									label: t`Column`,
									icon: <BarChart3 />,
								},
								{
									value: "stacked-column",
									label: t`Stacked column`,
									icon: <ChartColumnStacked />,
								},
								{
									value: "pie",
									label: t`Pie`,
									icon: <ChartPie />,
									disabled: axes.groupings.length === 0,
								},
								{ value: "line", label: t`Line`, icon: <LineChart /> },
								{ value: "area", label: t`Area`, icon: <AreaChart /> },
								{
									value: "stacked-area",
									label: t`Stacked area`,
									icon: <AreaChart />,
								},
								{
									value: "stacked-line",
									label: t`Stacked line`,
									icon: <LineChart />,
								},
							]}
							onChange={(next) =>
								onChange({
									type: next as ChartSettings["type"],
									...(next === "pie" && {
										x: axes.groupings.some((item) => item.value === x)
											? x
											: "component",
										colour: null,
										facet: null,
									}),
								})
							}
						/>
					</>
				)}
			</div>
		</ScrollArea>
	);
	return (
		<>
			{formula}
			<CustomiseHeader onHide={onHide}>
				<CustomiseTitle>{t`Customise`}</CustomiseTitle>
			</CustomiseHeader>
			{unfit === "framework" ? (
				<div ref={tabsRef} className="min-h-0 flex-1">
					{chartForm}
				</div>
			) : (
				<Tabs
					ref={tabsRef}
					value={tab}
					onValueChange={(next) => onTab(next as CustomiseTab)}
					className="min-h-0 flex-1 gap-0"
				>
					<TabsList
						variant="line"
						className="w-full justify-start gap-4 border-b px-4"
					>
						<TabsTrigger value="chart" className="flex-none px-0.5">
							{t`Chart`}
						</TabsTrigger>
						<Tooltip disabled={filterable}>
							<TooltipTrigger
								render={
									<TabsTrigger
										value="filters"
										disabled={!filterable}
										aria-describedby={filterable ? undefined : `${id}-why`}
										// A disabled tab still takes the pointer, for its reason.
										className="flex-none px-0.5 aria-disabled:pointer-events-auto"
									/>
								}
							>
								{t`Filters`}{" "}
								{filters > 0 && (
									<span className="min-w-5 rounded-full bg-brand px-1.5 text-brand-foreground text-xs tabular-nums">
										{i18n.number(filters)}
									</span>
								)}
							</TooltipTrigger>
							<TooltipContent>{why}</TooltipContent>
						</Tooltip>
					</TabsList>
					{!filterable && (
						<span id={`${id}-why`} className="sr-only">
							{why}
						</span>
					)}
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
								typeNoun={typeNoun}
								readOnly={readOnly}
								onChange={(filter) => onChange({ filter })}
							/>
						</ScrollArea>
					</TabsContent>
					<TabsContent value="chart" className="min-h-0">
						{chartForm}
					</TabsContent>
				</Tabs>
			)}
			{settings.preset !== null && (
				<div className="mt-auto flex shrink-0 justify-end border-t px-4 py-3">
					<Button variant="outline" disabled={!onReset} onClick={onReset}>
						<RotateCcw />
						{t`Reset to preset`}
					</Button>
				</div>
			)}
		</>
	);
}

export function CustomiseFormula({
	visible,
	network,
	initial,
	initialName,
	initialUnit = "",
	refusal,
	onApply,
	onClose,
	onHide,
}: {
	// False while Add a filter shows the Filters tab over a draft kept mounted.
	visible: boolean;
	network: Network;
	initial: string;
	initialName: string;
	initialUnit?: string;
	refusal: (expression: string) => string | undefined;
	onApply?: (expression: string, name: string, unit: string) => void;
	onClose: () => void;
	onHide: () => void;
}) {
	const { t } = useLingui();
	const box = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		if (visible) box.current?.focus();
	}, [visible]);
	const header = (
		<CustomiseHeader onHide={onHide} className="ps-2.5">
			<Button
				variant="ghost"
				size="icon"
				aria-label={t`Back to Customise`}
				onClick={onClose}
			>
				<ChevronLeftIcon />
			</Button>
			{/* The drawer's name follows the last title to mount, so only a shown one does. */}
			{visible && (
				<CustomiseTitle className="ms-1">
					{!onApply
						? t`View formula`
						: initial === ""
							? t`Write a formula`
							: t`Edit formula`}
				</CustomiseTitle>
			)}
		</CustomiseHeader>
	);
	return onApply ? (
		<CustomiseFormulaWrite
			network={network}
			initial={initial}
			initialName={initialName}
			initialUnit={initialUnit}
			refusal={refusal}
			onApply={onApply}
			onClose={onClose}
			box={box}
			header={header}
		/>
	) : (
		<fieldset
			aria-label={t`Formula`}
			className="flex min-h-0 min-w-0 flex-1 flex-col"
			onKeyDown={closeOnEscape(onClose)}
		>
			{header}
			<ScrollArea className="min-h-0 flex-1">
				<div className="p-4">
					<ExpressionEditor
						ref={box}
						network={network}
						mode="derived"
						label={t`Expression`}
						value={initial}
						readOnly
					/>
				</div>
			</ScrollArea>
		</fieldset>
	);
}

// Escape goes back to the form, not out of Customise.
const closeOnEscape = (onClose: () => void) => (event: KeyboardEvent) => {
	if (event.key !== "Escape") return;
	event.preventDefault();
	event.stopPropagation();
	onClose();
};

function CustomiseFormulaWrite({
	network,
	initial,
	initialName,
	initialUnit,
	refusal,
	onApply,
	onClose,
	box,
	header,
}: {
	network: Network;
	initial: string;
	initialName: string;
	initialUnit: string;
	refusal: (expression: string) => string | undefined;
	onApply: (expression: string, name: string, unit: string) => void;
	onClose: () => void;
	box: RefObject<HTMLTextAreaElement | null>;
	header: ReactNode;
}) {
	const { t } = useLingui();
	const id = useId();
	const form = useForm({
		defaultValues: {
			name: initialName,
			expression: initial,
			unit: initialUnit,
		},
		onSubmit: ({ value }) =>
			onApply(value.expression, value.name.trim(), value.unit.trim()),
	});
	const expression = useStore(form.store, (state) => state.values.expression);
	const preview = useMemo(() => networkPreview(network, "derived"), [network]);
	const { check, canApply, unit } = useFormulaCheck(
		network,
		expression,
		refusal,
	);
	// An unchanged formula keeps the value it opened on, with its name and unit,
	// unless the place it is written refuses it.
	const unchanged =
		initial !== "" &&
		expression === initial &&
		refusal(expression) === undefined;
	return (
		<form
			noValidate
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				if (canApply || unchanged) void form.handleSubmit();
			}}
			onKeyDown={closeOnEscape(onClose)}
		>
			{header}
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-5 p-4">
					<FloatingField htmlFor={`${id}-name`} label={t`Name`} invalid={false}>
						<form.Field name="name">
							{(field) => (
								<Input
									id={`${id}-name`}
									className="h-11.5 rounded-lg px-3"
									autoComplete="off"
									placeholder={t`Named by its formula`}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							)}
						</form.Field>
					</FloatingField>
					<form.Field name="expression">
						{(field) => (
							<ExpressionEditor
								ref={box}
								network={network}
								mode="derived"
								label={t`Expression`}
								required
								value={field.state.value}
								onChange={field.handleChange}
								onBlur={field.handleBlur}
								check={check}
								preview={preview}
							/>
						)}
					</form.Field>
					<FloatingField htmlFor={`${id}-unit`} label={t`Unit`} invalid={false}>
						<form.Field name="unit">
							{(field) => (
								<Input
									id={`${id}-unit`}
									className="h-11.5 rounded-lg px-3"
									autoComplete="off"
									placeholder={unit ?? (unit === null ? t`No unit` : "")}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							)}
						</form.Field>
					</FloatingField>
				</div>
			</ScrollArea>
			<div className="mt-auto flex shrink-0 justify-end gap-2 border-t px-4 py-3">
				<Button type="button" variant="ghost" onClick={onClose}>
					{t`Cancel`}
				</Button>
				<Button type="submit" disabled={!canApply && !unchanged}>
					{t`Apply`}
				</Button>
			</div>
		</form>
	);
}

export function CustomiseOption({
	id,
	icon,
	label,
	className,
	children,
}: {
	id: string;
	icon: ReactNode;
	label: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<div className={cn("flex flex-col gap-1.5", className)}>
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

/** With several values the list stays open, so each click ticks or unticks one more. */
export function CustomiseSelect<Value extends string | readonly string[]>({
	id,
	icon,
	label,
	value,
	items,
	onChange,
	disabled,
	hint,
	children,
}: {
	id: string;
	icon: ReactNode;
	label: string;
	value: Value;
	disabled?: boolean;
	items: readonly {
		value: string;
		label: string;
		glyph?: string;
		icon?: ReactNode;
		disabled?: boolean;
	}[];
	onChange: (value: Value extends string ? string : string[]) => void;
	hint?: string;
	children?: ReactNode;
}) {
	const shown = (picked: typeof items) => (
		<span className="flex min-w-0 items-center gap-1.5">
			{picked.map(
				(item) =>
					item.glyph && <ComponentGlyph key={item.value} glyph={item.glyph} />,
			)}
			{picked.length === 1 && picked[0]?.icon}
			<span className="truncate">
				{picked.map((item) => item.label).join(", ")}
			</span>
		</span>
	);
	const options = items.map((item) => (
		<SelectItem key={item.value} value={item.value} disabled={item.disabled}>
			{shown([item])}
		</SelectItem>
	));
	return (
		<CustomiseOption id={id} icon={icon} label={label}>
			<Select
				multiple={Array.isArray(value)}
				value={value}
				items={items}
				disabled={disabled}
				onValueChange={(next: string | string[] | null) => {
					if (
						Array.isArray(next)
							? next.length > 0
							: next !== null && next !== value
					)
						onChange(next as Parameters<typeof onChange>[0]);
				}}
			>
				<SelectTrigger id={id} className="w-full">
					<SelectValue>
						{(current: string | string[]) => {
							const picked = items.filter((item) =>
								[current].flat().includes(item.value),
							);
							return picked.length > 0 && shown(picked);
						}}
					</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{hint ? (
						<SelectGroup>
							{options}
							<SelectSeparator />
							<SelectLabel>{hint}</SelectLabel>
						</SelectGroup>
					) : (
						options
					)}
				</SelectContent>
			</Select>
			{children}
		</CustomiseOption>
	);
}

export function CustomiseValue({
	id,
	choices,
	picked,
	onPick,
	onWriteFormula,
	disabled = false,
	children,
}: {
	id: string;
	choices: ValueGroup[];
	picked: ValueChoice | undefined;
	onPick: (choice: ValueChoice) => void;
	onWriteFormula?: () => void;
	disabled?: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	return (
		<Combobox<ValueChoice>
			open={open}
			onOpenChange={setOpen}
			items={choices}
			value={picked ?? null}
			itemToStringLabel={(choice) => choice.label}
			isItemEqualToValue={(a, b) => a.formula.id === b.formula.id}
			onValueChange={(choice) => {
				if (choice) onPick(choice);
			}}
		>
			<ComboboxTrigger
				id={id}
				disabled={disabled}
				className="flex h-7.5 w-full items-center gap-1.5 rounded-md border border-input bg-card ps-2.5 pe-2 text-start text-sm outline-none hover:border-foreground-faint focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 [&>svg:last-child]:ms-auto"
			>
				{children}
			</ComboboxTrigger>
			<ComboboxContent className="flex min-w-72 flex-col">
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
									<ComboboxItem key={choice.formula.id} value={choice}>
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
					<div className="shrink-0 border-t p-1">
						<Button
							variant="ghost"
							size="sm"
							className="w-full justify-start"
							onClick={() => {
								setOpen(false);
								onWriteFormula();
							}}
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

export function CustomiseHeader({
	onHide,
	className,
	children,
}: {
	onHide: () => void;
	className?: string;
	children: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<div
			className={cn(
				"flex min-h-14 shrink-0 items-center gap-0.5 border-b py-2.5 ps-4 pe-2.5",
				className,
			)}
		>
			{children}
			<Button
				variant="ghost"
				size="icon"
				aria-label={t`Hide settings`}
				className="ms-auto"
				onClick={onHide}
			>
				<PanelRightCloseIcon />
			</Button>
		</div>
	);
}

export function CustomiseTitle({
	className,
	children,
}: {
	className?: string;
	children: ReactNode;
}) {
	return (
		<h2
			data-customise-title
			className={cn("font-semibold text-base", className)}
		>
			{children}
		</h2>
	);
}
