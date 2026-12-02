import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { ChartFilter } from "@/features/visualisation/filters";
import type { ChartSettings, Formula } from "@/features/visualisation/utils";

export const FACET_LIMIT = 12;
export const X_LIMIT = 100;
export const ZOOM_PAUSE = 350;
/**
 * A card header's text toggle, Customise and Show data: underlined while open, and an
 * icon alone in a card under `@2xl` (42rem) wide. Its label takes HEADER_LABEL.
 */
export const HEADER_TOGGLE =
	"relative inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-sm px-1 @max-2xl:w-7 font-medium text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-expanded:underline data-popup-open:underline [&_svg]:size-3.5";
export const HEADER_LABEL = "@max-2xl:sr-only";
// The container queries' widths in rem, `@md` and `@2xl`, for what CSS cannot reach:
// the portalled menu and tooltips.
export const NARROW_CARD = 28;
export const FOLDED_CARD = 42;
export const APPLIED_TINT = 1200;
export const RUNNING_CHARTS = 2;
// How long the value picker and the number box wait after the last change before they save.
export const FILTER_PAUSE = 300;
export const EMISSIONS =
	"where(Generator.efficiency > 0, supply(Generator) / Generator.efficiency * Generator.carrier.co2_emissions)";

type Preset = Omit<
	ChartSettings,
	"preset" | "width" | "resolution" | "facet" | "xLimit" | "value" | "filter"
> &
	Partial<Pick<ChartSettings, "resolution">> & {
		title: MessageDescriptor;
		value: Formula;
	};

const plain = (
	expression: string,
	name = expression.split(".").at(-1) ?? "",
) => ({
	id: `attribute:${expression}`,
	name,
	expression,
	unit: null,
});

const measure = (name: string) => ({
	id: `measure:${name}(Generator)`,
	name,
	expression: `${name}(Generator)`,
	unit: null,
});

const PYPSA: readonly Preset[] = [
	{
		id: "dispatch",
		title: msg`Dispatch over time by carrier`,
		result: true,
		componentType: "Generator",
		value: plain("Generator.p"),
		x: "time",
		colour: "carrier",
		aggregate: "sum",
		type: "stacked-column",
	},
	{
		id: "generation-share",
		title: msg`Generation share by carrier`,
		result: true,
		componentType: "Generator",
		value: measure("supply"),
		x: "carrier",
		colour: null,
		aggregate: "sum",
		type: "pie",
	},
	{
		id: "nodal-prices",
		title: msg`Nodal prices over time by bus`,
		result: true,
		componentType: "Bus",
		value: plain("Bus.marginal_price"),
		x: "time",
		colour: "component",
		aggregate: "mean",
		type: "line",
	},
	{
		id: "state-of-charge",
		title: msg`Storage state of charge over time`,
		result: true,
		componentType: "StorageUnit",
		value: plain("StorageUnit.state_of_charge"),
		x: "time",
		colour: null,
		aggregate: "sum",
		type: "line",
	},
	{
		id: "curtailment",
		title: msg`Curtailment by carrier`,
		result: true,
		componentType: "Generator",
		value: measure("curtailment"),
		x: "carrier",
		colour: null,
		aggregate: "sum",
		type: "column",
	},
	{
		id: "emissions",
		title: msg`Emissions by carrier`,
		result: true,
		componentType: "Generator",
		value: {
			id: "calculated:emissions",
			name: "Emissions",
			expression: EMISSIONS,
			unit: "t",
		},
		x: "carrier",
		colour: null,
		aggregate: "sum",
		type: "column",
	},
	{
		id: "line-loading",
		title: msg`Line loading`,
		result: true,
		componentType: "Line",
		value: {
			id: "calculated:line-loading",
			name: "Line loading",
			expression:
				"where(Line.s_nom_opt > 0, max(abs(Line.p0), over=time) / Line.s_nom_opt)",
			unit: null,
		},
		x: "component",
		colour: null,
		aggregate: "sum",
		type: "bar",
	},
	{
		id: "investment-cost",
		title: msg`Investment cost by carrier`,
		result: true,
		componentType: "Generator",
		value: measure("capex"),
		x: "carrier",
		colour: null,
		aggregate: "sum",
		type: "column",
	},
	{
		id: "operating-cost",
		title: msg`Operating cost by carrier`,
		result: true,
		componentType: "Generator",
		value: measure("opex"),
		x: "carrier",
		colour: null,
		aggregate: "sum",
		type: "column",
	},
	{
		id: "installed-capacity",
		title: msg`Installed capacity by carrier`,
		result: false,
		componentType: "Generator",
		value: plain("Generator.p_nom"),
		x: "carrier",
		colour: null,
		aggregate: "sum",
		type: "column",
	},
	{
		id: "capacity-by-bus",
		title: msg`Capacity by bus, coloured by carrier`,
		result: false,
		componentType: "Generator",
		value: plain("Generator.p_nom"),
		x: "bus",
		colour: "carrier",
		aggregate: "sum",
		type: "stacked-column",
	},
	{
		id: "demand",
		title: msg`Demand over time`,
		result: false,
		componentType: "Load",
		value: plain("Load.p_set"),
		x: "time",
		colour: null,
		aggregate: "sum",
		type: "line",
	},
	{
		id: "availability",
		title: msg`Availability over time by carrier`,
		result: false,
		componentType: "Generator",
		value: plain("Generator.p_max_pu"),
		x: "time",
		colour: "carrier",
		aggregate: "mean",
		type: "line",
		resolution: "daily",
	},
	{
		id: "line-capacity",
		title: msg`Line capacity`,
		result: false,
		componentType: "Line",
		value: plain("Line.s_nom"),
		x: "component",
		colour: null,
		aggregate: "sum",
		type: "bar",
	},
	{
		id: "link-capacity",
		title: msg`Link capacity`,
		result: false,
		componentType: "Link",
		value: plain("Link.p_nom"),
		x: "component",
		colour: null,
		aggregate: "sum",
		type: "bar",
	},
	{
		id: "storage-power",
		title: msg`Storage power by carrier`,
		result: false,
		componentType: "StorageUnit",
		value: plain("StorageUnit.p_nom"),
		x: "carrier",
		colour: null,
		aggregate: "sum",
		type: "column",
	},
	{
		id: "storage-energy",
		title: msg`Storage energy by carrier`,
		result: false,
		componentType: "StorageUnit",
		value: {
			id: "calculated:storage-energy",
			name: "Energy capacity",
			expression: "StorageUnit.p_nom * StorageUnit.max_hours",
			unit: "MWh",
		},
		x: "carrier",
		colour: null,
		aggregate: "sum",
		type: "column",
	},
	{
		id: "marginal-cost",
		title: msg`Marginal cost by carrier`,
		result: false,
		componentType: "Generator",
		value: plain("Generator.marginal_cost"),
		x: "carrier",
		colour: null,
		aggregate: "mean",
		type: "column",
	},
	{
		id: "capital-cost",
		title: msg`Capital cost by carrier`,
		result: false,
		componentType: "Generator",
		value: plain("Generator.capital_cost"),
		x: "carrier",
		colour: null,
		aggregate: "mean",
		type: "column",
	},
];

/** A figure whose name is missing here draws no tile. */
export const FIGURE_LABELS: ReadonlyMap<string, MessageDescriptor> = new Map([
	["co2_emissions", msg`CO₂`],
	["curtailment", msg`Curtailment`],
	["peak_line_loading", msg`Peak line loading`],
]);

// The words of the preset formulas the app names itself, by formula id.
export const FORMULA_NAMES: ReadonlyMap<string, MessageDescriptor> = new Map([
	["calculated:emissions", msg`Emissions`],
	["calculated:line-loading", msg`Line loading`],
	["calculated:storage-energy", msg`Energy capacity`],
]);

export const PRESET_TITLES: ReadonlyMap<string, MessageDescriptor> = new Map(
	PYPSA.map(({ id, title }) => [id, title]),
);

export const NO_FILTER: ChartFilter = Object.freeze({
	match: "all",
	conditions: Object.freeze([]),
});

export const DEFAULT_CHARTS: readonly (ChartSettings & { value: Formula })[] =
	PYPSA.map(({ title: _, ...preset }) => ({
		preset: preset.id,
		facet: null,
		resolution: "as-modelled",
		xLimit: "largest",
		filter: NO_FILTER,
		...preset,
		width: preset.x === "time" ? "full" : "half",
	}));
