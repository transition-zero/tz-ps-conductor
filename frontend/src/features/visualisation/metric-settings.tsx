import { useLingui } from "@lingui/react/macro";
import type { Network, RunFact } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useId, useRef, useState } from "react";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { typeLabel, typePlural } from "@/features/networks/utils";
import {
	blankFormula,
	factLabel,
	formulaSettings,
	metricLabel,
	storedFilter,
} from "@/features/visualisation/cards";
import { ChartFilters } from "@/features/visualisation/chart-filters";
import {
	type CustomiseCatalogue,
	CustomiseFormula,
	CustomiseHeader,
	CustomiseOption,
	CustomiseSelect,
	type CustomiseTab,
	CustomiseTitle,
	CustomiseValue,
} from "@/features/visualisation/customise";
import { unfilterable } from "@/features/visualisation/filters";
import type { MetricCard } from "@/features/visualisation/model";
import {
	AGGREGATES,
	nameOf,
	readsResults,
	shapeOf,
	typesRead,
	valueChoices,
	writtenFormula,
} from "@/features/visualisation/utils";
import { cn } from "@/lib/utils";
import { Blocks, Hash, Sigma, Tag } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import { Switch } from "@/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";

const TREND_ROWS = 3;

export interface MetricSettingsProps {
	card: MetricCard;
	network: Network;
	catalogue: CustomiseCatalogue;
	carriers: ReadonlyMap<string, { label?: string; colour?: string }>;
	/** The facts the version's run lists; none for a version not solved. */
	facts: readonly RunFact[];
	/** The label the card shows while it holds none of its own. */
	label: string;
	tab: CustomiseTab;
	onTab: (tab: CustomiseTab) => void;
	onHide: () => void;
	readOnly: boolean;
	onChange: (card: MetricCard) => void;
}

export function MetricSettings({
	card,
	network,
	catalogue,
	carriers,
	facts,
	label,
	tab,
	onTab,
	onHide,
	readOnly,
	onChange,
}: MetricSettingsProps) {
	const { t, i18n } = useLingui();
	const id = useId();
	const groupLabels = useGroupLabels();
	const [writing, setWriting] = useState(false);
	const wrote = useRef(false);
	// Closing the formula unmounts what held the focus, so it returns to Value.
	useEffect(() => {
		if (writing) wrote.current = true;
		else if (wrote.current) {
			wrote.current = false;
			document.getElementById(`${id}-value`)?.focus();
		}
	}, [writing, id]);
	// The label follows the source until one is typed.
	const [typed, setTyped] = useState(
		() => card.label !== "" && card.label !== label,
	);
	const { source } = card;
	const solved = network.results_run_id != null;
	const settings = formulaSettings(card);
	const auto = (next: MetricCard) =>
		typed ? next : { ...next, label: metricLabel(i18n, next, facts) };
	const change = (next: Partial<MetricCard>) =>
		onChange(auto({ ...card, ...next }));
	const formula = source.kind === "formula" ? source : undefined;
	const value = settings.value;
	const varies =
		value !== null &&
		shapeOf(
			value.expression,
			catalogue.descriptions,
			catalogue.measures,
			catalogue.builtIns,
		)?.time === true;
	const setFormula = (next: Partial<NonNullable<typeof formula>>) =>
		formula &&
		change({
			source: { ...formula, ...next },
			...(next.value && { trend: false }),
		});
	if (formula && writing)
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
				onApply={
					readOnly
						? undefined
						: (expression, name) => {
								setWriting(false);
								const [only, ...more] = typesRead(expression);
								const moved =
									only !== undefined &&
									more.length === 0 &&
									only !== formula.component_type;
								setFormula({
									value: writtenFormula(expression, name),
									...(moved && { component_type: only, filter: null }),
								});
							}
				}
				onClose={() => setWriting(false)}
				onHide={onHide}
			/>
		);
	const choices = formula
		? valueChoices(
				i18n,
				groupLabels,
				settings.componentType,
				catalogue.descriptions,
				catalogue.measures,
				catalogue.builtIns,
				network.derived_values ?? [],
				solved,
				catalogue.presets,
			)
		: [];
	const picked = choices
		.flatMap(({ items }) => items)
		.find((choice) => choice.formula.id === value?.id);
	const factItems = [
		...facts.map(({ name, label }) => ({ value: name, label })),
		...(source.kind === "run_fact" &&
		!facts.some(({ name }) => name === source.name)
			? [{ value: source.name, label: factLabel(i18n, source.name, facts) }]
			: []),
	];
	// Before a solve a fact has no value, so only a card already reading one offers it.
	const offersFacts = solved || source.kind === "run_fact";
	const form = (
		<ScrollArea className="h-full">
			<div className="flex flex-col gap-3.5 p-4">
				<div className="flex flex-col gap-1.5">
					<span id={`${id}-source`} className="font-medium text-sm">
						{t`Source`}
					</span>
					<ToggleGroup
						aria-labelledby={`${id}-source`}
						className={cn(
							"grid w-full",
							offersFacts ? "grid-cols-2" : "grid-cols-1",
						)}
						disabled={readOnly}
						value={[source.kind]}
						onValueChange={([next]) => {
							if (next === undefined || next === source.kind) return;
							change(
								next === "formula"
									? {
											source: blankFormula(
												catalogue.types[0]?.component_type ?? null,
											),
										}
									: {
											source: {
												kind: "run_fact",
												name: facts[0]?.name ?? "objective",
											},
											trend: false,
										},
							);
						}}
					>
						{offersFacts && (
							<ToggleGroupItem value="run_fact">{t`Run fact`}</ToggleGroupItem>
						)}
						<ToggleGroupItem value="formula">{t`Formula`}</ToggleGroupItem>
					</ToggleGroup>
					<p className="text-muted-foreground text-xs">
						{formula
							? t`Calculated when the card loads. It can take a while on a large model.`
							: t`Read from the solve, so it shows at once on any size of model.`}
					</p>
				</div>
				{source.kind === "run_fact" && (
					<CustomiseSelect
						id={`${id}-fact`}
						icon={<Hash />}
						label={t`Run fact`}
						value={source.name}
						items={factItems}
						onChange={(name) => change({ source: { kind: "run_fact", name } })}
					/>
				)}
				{formula && (
					<>
						<CustomiseSelect
							id={`${id}-component`}
							icon={<Blocks />}
							label={t`Component`}
							value={formula.component_type ?? ""}
							items={catalogue.types.map((type) => ({
								value: type.component_type,
								label: typeLabel(type.url_token),
								glyph: type.display.glyph,
							}))}
							onChange={(next) =>
								setFormula({
									component_type: next,
									value: { id: "", name: "", expression: "", unit: null },
									filter: null,
								})
							}
						/>
						<CustomiseOption
							id={`${id}-value`}
							icon={<Hash />}
							label={t`Value`}
						>
							<CustomiseValue
								id={`${id}-value`}
								choices={choices}
								picked={picked}
								onPick={(choice) => setFormula({ value: choice.formula })}
								onWriteFormula={readOnly ? undefined : () => setWriting(true)}
							>
								{value && (
									<span className="truncate">
										{picked?.label ?? nameOf(i18n, value)}
									</span>
								)}
							</CustomiseValue>
						</CustomiseOption>
						<CustomiseSelect
							id={`${id}-aggregate`}
							icon={<Sigma />}
							label={t`Aggregation`}
							value={formula.aggregate}
							items={Object.entries(AGGREGATES).map(([key, name]) => ({
								value: key,
								label: i18n._(name),
							}))}
							onChange={(next) =>
								setFormula({ aggregate: next as typeof formula.aggregate })
							}
						/>
					</>
				)}
				<div className="flex flex-col gap-1.5">
					<Label
						htmlFor={`${id}-label`}
						className="flex items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:text-muted-foreground"
					>
						<Tag />
						{t`Label`}
					</Label>
					<Input
						id={`${id}-label`}
						autoComplete="off"
						disabled={readOnly}
						value={typed ? card.label : label}
						onChange={(event) => {
							setTyped(true);
							onChange({ ...card, label: event.target.value });
						}}
					/>
				</div>
				<div className="flex items-start gap-2.5">
					<Switch
						id={`${id}-trend`}
						aria-describedby={`${id}-trend-help`}
						className="mt-0.5"
						disabled={readOnly || !varies}
						checked={card.trend && varies}
						onCheckedChange={(trend) =>
							change({
								trend,
								...(trend && { rows: Math.max(card.rows, TREND_ROWS) }),
							})
						}
					/>
					<span className="flex flex-col gap-0.5">
						<Label htmlFor={`${id}-trend`}>{t`Show trend over time`}</Label>
						<span
							id={`${id}-trend-help`}
							className="text-foreground-secondary text-xs"
						>
							{varies
								? t`A line along the bottom of the card. The card grows to 3 rows.`
								: t`Only a formula that varies over time has a trend.`}
						</span>
					</span>
				</div>
			</div>
		</ScrollArea>
	);
	const unfit = formula && unfilterable(settings, network.framework);
	return (
		<>
			<CustomiseHeader onHide={onHide}>
				<CustomiseTitle>{t`Metric`}</CustomiseTitle>
			</CustomiseHeader>
			{!formula || unfit === "framework" ? (
				<div className="min-h-0 flex-1">{form}</div>
			) : (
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
							{t`Metric`}
						</TabsTrigger>
						<TabsTrigger
							value="filters"
							disabled={unfit !== undefined}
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
								typeNoun={typePlural(
									catalogue.framework,
									settings.componentType,
								)}
								readOnly={readOnly}
								onChange={(filter) =>
									setFormula({ filter: storedFilter({ ...settings, filter }) })
								}
							/>
						</ScrollArea>
					</TabsContent>
					<TabsContent value="chart" className="min-h-0">
						{form}
					</TabsContent>
				</Tabs>
			)}
		</>
	);
}
