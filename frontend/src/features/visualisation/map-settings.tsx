import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { useId, useState } from "react";
import { useGroupLabels } from "@/features/components/use-group-labels";
import { typeLabel, typeNounOne } from "@/features/networks/utils";
import {
	type CustomiseCatalogue,
	CustomiseFormula,
	CustomiseHeader,
	CustomiseOption,
	CustomiseSelect,
	CustomiseTitle,
	CustomiseValue,
} from "@/features/visualisation/customise";
import {
	busViewsOf,
	MAP_VIEWS,
	mapTitle,
	valueKey,
	viewName,
	viewPlays,
} from "@/features/visualisation/map-views";
import {
	BRANCH_VIEWS,
	type BranchView,
	type BusView,
	type MapBuses,
	type MapCard,
	type MapValue,
} from "@/features/visualisation/model";
import {
	nameOf,
	readsResults,
	shapeOf,
	typesRead,
	type ValueChoice,
	type ValueGroup,
	valueChoices,
	writtenFormula,
} from "@/features/visualisation/utils";
import { Blocks, Hash, Sigma, Tag } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";

const VIEW_LINES: Record<BranchView | BusView, MessageDescriptor> = {
	"power-flow": msg`Loading against each line's and link's limit, with flow as width and arrows. Plays over the card's time window.`,
	"peak-loading": msg`The highest loading of each line and link, summarised over the card's time window.`,
	"average-loading": msg`The mean loading of each line and link, summarised over the card's time window.`,
	"hours-at-limit": msg`Hours each line and link spends at 99 % of its limit or more, summarised over the card's time window.`,
	"energy-moved": msg`The energy each line and link carries either way, summarised over the card's time window.`,
	"capacity-added": msg`The capacity the solve added to each line and link. It does not change over time.`,
	price: msg`Each bus's marginal price. Plays over the card's time window.`,
	"average-price": msg`Each bus's mean marginal price, summarised over the card's time window.`,
	"net-import-export": msg`What each bus generates beyond what it uses: above 0 it exports, below 0 it imports. Plays over the card's time window.`,
	generation: msg`The output of the generators at each bus. Plays over the card's time window.`,
	"installed-capacity": msg`The capacity of the generators at each bus. It does not change over time.`,
	demand: msg`The demand of the loads at each bus. Plays over the card's time window when it varies.`,
	"storage-level": msg`The energy held by the storage units at each bus. Plays over the card's time window.`,
};

const AGGREGATIONS = ["sum", "mean", "max", "min"] as const;

const NONE = "none";

type Value = MapValue<BranchView | BusView>;

export interface MapSettingsProps {
	card: MapCard;
	network: Network;
	catalogue: CustomiseCatalogue;
	onHide: () => void;
	onChange: (card: MapCard) => void;
}

export function MapSettings({
	card,
	network,
	catalogue,
	onHide,
	onChange,
}: MapSettingsProps) {
	const { t, i18n } = useLingui();
	const id = useId();
	const groupLabels = useGroupLabels();
	const [writing, setWriting] = useState<"branches" | "buses">();
	const solved = network.results_run_id != null;
	const { descriptions, measures, builtIns } = catalogue;
	// A component picked with no value yet stays here: the card stores no bus layer until
	// it has a value.
	const [pending, setPending] = useState<Omit<MapBuses, "value">>();
	const busType =
		card.buses?.component_type ?? pending?.component_type ?? "Bus";
	const aggregate = card.buses?.aggregate ?? pending?.aggregate ?? "sum";
	const tokenOf = (type: string) =>
		catalogue.framework.find(({ component_type }) => component_type === type)
			?.url_token ?? "";
	const shape = (expression: string) =>
		shapeOf(expression, descriptions, measures, builtIns);

	const viewChoice = (view: BranchView | BusView): ValueChoice => ({
		label: viewName(i18n, view),
		formula: {
			id: `view:${view}`,
			name: viewName(i18n, view),
			expression: "",
			unit: null,
		},
		result: true,
		types: [],
		shape: { components: true, time: viewPlays(view) },
		...(!solved &&
			!MAP_VIEWS[view].input && {
				refused: t`Reads results; solve this version first`,
			}),
	});
	const none: ValueGroup = {
		value: t`None`,
		items: [
			{
				label: t`None`,
				formula: { id: NONE, name: t`None`, expression: "", unit: null },
				result: false,
				types: [],
				shape: { components: true, time: false },
			},
		],
	};
	// Attributes and saved formulas on one type, without the chart presets or measures.
	const ownChoices = (type: string, prefix: string | undefined) =>
		valueChoices(
			i18n,
			groupLabels,
			type,
			descriptions,
			measures,
			builtIns,
			network.derived_values ?? [],
			solved,
			[],
		).flatMap((group) => {
			const items = group.items.filter(
				({ formula, types, shape }) =>
					!formula.id.startsWith("measure:") &&
					types.length === 1 &&
					types[0] === type &&
					shape.components,
			);
			return items.length === 0
				? []
				: [
						{
							value: prefix ? `${prefix} · ${group.value}` : group.value,
							items,
						},
					];
		});
	const branchChoices: ValueGroup[] = [
		{ value: t`Map views`, items: BRANCH_VIEWS.map(viewChoice) },
		...ownChoices("Line", typeLabel("lines")),
		...ownChoices("Link", typeLabel("links")),
		none,
	];
	const busViews = busViewsOf(busType);
	const busChoices: ValueGroup[] = [
		...(busViews.length > 0
			? [{ value: t`Map views`, items: busViews.map(viewChoice) }]
			: []),
		...ownChoices(busType, undefined),
		none,
	];
	const pickedValue = (choice: ValueChoice): Value | null =>
		choice.formula.id === NONE
			? null
			: choice.formula.id.startsWith("view:")
				? { view: choice.formula.id.slice(5) as BranchView | BusView }
				: { formula: choice.formula };
	const pickedIn = (choices: ValueGroup[], value: Value | null) =>
		choices
			.flatMap(({ items }) => items)
			.find(({ formula }) => formula.id === valueKey(value));
	const shownName = (value: Value | null) =>
		value === null
			? t`None`
			: "view" in value
				? viewName(i18n, value.view)
				: nameOf(i18n, value.formula);
	const lineOf = (value: Value | null) => {
		if (value === null) return undefined;
		if ("view" in value) return i18n._(VIEW_LINES[value.view]);
		const { expression } = value.formula;
		if (shape(expression)?.time)
			return t`Plays over the card's time window when it varies.`;
		return /over\s*=\s*time/.test(expression)
			? t`Summarised over the card's time window.`
			: t`It does not change over time.`;
	};
	const setBuses = ({
		value,
		...buses
	}: Omit<MapBuses, "value"> & { value: MapBuses["value"] | null }) => {
		setPending(buses);
		onChange({ ...card, buses: value === null ? null : { ...buses, value } });
	};
	const busTypes = [
		{
			value: "Bus",
			label: typeLabel("buses"),
			glyph: catalogue.types.find(({ url_token }) => url_token === "buses")
				?.display.glyph,
			note: t`one value per bus`,
		},
		...catalogue.types
			.filter(
				({ component_type }) =>
					component_type !== "Bus" &&
					descriptions
						.find((each) => each.component_type === component_type)
						?.fields.some(({ name }) => name === "bus"),
			)
			.map((type) => {
				const count = i18n.number(
					network.component_counts?.[type.url_token] ?? 0,
				);
				return {
					value: type.component_type,
					label: typeLabel(type.url_token),
					glyph: type.display.glyph,
					note: t`${count}, grouped by bus`,
				};
			}),
	];
	const noun = typeNounOne(tokenOf(busType)) ?? busType;
	const aggregations: Record<(typeof AGGREGATIONS)[number], [string, string]> =
		{
			sum: [t`Sum`, t`total at the bus`],
			mean: [t`Mean`, t`per ${noun}`],
			max: [t`Max`, t`the largest one`],
			min: [t`Min`, t`the smallest one`],
		};

	const refusal =
		(layer: "branches" | "buses") =>
		(expression: string): string | undefined => {
			if (!solved && readsResults(expression, descriptions))
				return t`Reads results; solve this version first.`;
			const types = typesRead(expression);
			const [only, ...more] = types;
			const reads = types.join(", ") || t`no type`;
			if (layer === "branches") {
				if (
					only !== undefined &&
					more.length === 0 &&
					only !== "Line" &&
					only !== "Link"
				) {
					const atBus = busTypes.some(({ value }) => value === only);
					const plural = typeLabel(tokenOf(only));
					return atBus
						? t`A lines and links layer draws a formula on Line or Link. This one reads ${only}: pick ${plural} under Buses to show it at each bus.`
						: t`A lines and links layer draws a formula on Line or Link. This one reads ${only}.`;
				}
				if (only === undefined || more.length > 0)
					return t`A lines and links layer draws a formula on Line or Link. This one reads ${reads}.`;
				if (shape(expression)?.components === false)
					return t`A map needs one value per line or link; this formula adds them into one number`;
				return undefined;
			}
			if (only !== busType || more.length > 0)
				return t`The buses layer draws a formula on ${busType}. This one reads ${reads}.`;
			if (shape(expression)?.components === false)
				return t`A map needs one value per bus; this formula adds them into one number`;
			return undefined;
		};

	if (writing)
		return (
			<CustomiseFormula
				visible
				network={network}
				initial=""
				initialName=""
				refusal={refusal(writing)}
				onApply={(expression, name, unit) => {
					const value = { formula: writtenFormula(expression, name, unit) };
					setWriting(undefined);
					if (writing === "branches") onChange({ ...card, branches: value });
					else
						setBuses({
							component_type: busType,
							value,
							aggregate: busType === "Bus" ? null : aggregate,
						});
				}}
				onClose={() => setWriting(undefined)}
				onHide={onHide}
			/>
		);

	const busValue = card.buses?.value ?? null;
	return (
		<>
			<CustomiseHeader onHide={onHide}>
				<CustomiseTitle>{t`Map`}</CustomiseTitle>
			</CustomiseHeader>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-6 p-4">
					<section className="flex flex-col gap-3.5">
						<h3 className="font-semibold text-sm">{t`Lines and links`}</h3>
						<CustomiseOption
							id={`${id}-branches`}
							icon={<Hash />}
							label={t`Value`}
						>
							<CustomiseValue
								id={`${id}-branches`}
								choices={branchChoices}
								picked={pickedIn(branchChoices, card.branches)}
								onPick={(choice) =>
									onChange({
										...card,
										branches: pickedValue(
											choice,
										) as MapValue<BranchView> | null,
									})
								}
								onWriteFormula={() => setWriting("branches")}
							>
								<span className="truncate">{shownName(card.branches)}</span>
							</CustomiseValue>
							{lineOf(card.branches) && (
								<p className="text-muted-foreground text-xs">
									{lineOf(card.branches)}
								</p>
							)}
						</CustomiseOption>
					</section>
					<section className="flex flex-col gap-3.5">
						<h3 className="font-semibold text-sm">{t`Buses`}</h3>
						<CustomiseSelect
							id={`${id}-component`}
							icon={<Blocks />}
							label={t`Component`}
							value={busType}
							items={busTypes.map(({ note, ...type }) => ({
								...type,
								label: `${type.label} · ${note}`,
							}))}
							onChange={(next) =>
								setBuses({
									component_type: next,
									value: null,
									aggregate: next === "Bus" ? null : "sum",
								})
							}
						/>
						<CustomiseOption
							id={`${id}-buses`}
							icon={<Hash />}
							label={t`Value`}
						>
							<CustomiseValue
								id={`${id}-buses`}
								choices={busChoices}
								picked={pickedIn(busChoices, busValue)}
								onPick={(choice) =>
									setBuses({
										component_type: busType,
										value: pickedValue(choice) as MapValue<BusView> | null,
										aggregate: busType === "Bus" ? null : aggregate,
									})
								}
								onWriteFormula={() => setWriting("buses")}
							>
								<span className="truncate">{shownName(busValue)}</span>
							</CustomiseValue>
							{lineOf(busValue) && (
								<p className="text-muted-foreground text-xs">
									{lineOf(busValue)}
								</p>
							)}
						</CustomiseOption>
						{busType !== "Bus" && (
							<CustomiseSelect
								id={`${id}-aggregate`}
								icon={<Sigma />}
								label={t`Aggregation at each bus`}
								value={aggregate}
								items={AGGREGATIONS.map((each) => ({
									value: each,
									label: `${aggregations[each][0]} · ${aggregations[each][1]}`,
								}))}
								onChange={(next) =>
									setBuses({
										component_type: busType,
										value: busValue,
										aggregate: next as (typeof AGGREGATIONS)[number],
									})
								}
							/>
						)}
					</section>
					<div className="flex flex-col gap-1.5">
						<Label
							htmlFor={`${id}-title`}
							className="flex items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:text-muted-foreground"
						>
							<Tag />
							{t`Title`}
						</Label>
						<Input
							id={`${id}-title`}
							autoComplete="off"
							placeholder={mapTitle(i18n, { ...card, title: null })}
							value={card.title ?? ""}
							onChange={(event) =>
								onChange({ ...card, title: event.target.value || null })
							}
						/>
					</div>
				</div>
			</ScrollArea>
		</>
	);
}
