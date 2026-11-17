import { CalculatorIcon } from "@phosphor-icons/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import {
	getGetNetworkSnapshotWeightingsSuspenseQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import type {
	FieldHelper,
	FieldHelperPanelProps,
} from "#/features/components/field-helper";
import { CostCalculatorPanel } from "./cost-calculator-panel";

const NONE: string[] = [];

export function finiteIn(
	values: Readonly<Record<string, unknown>>,
	name: string,
): number | undefined {
	const value = values[name];
	const number =
		typeof value === "number"
			? value
			: typeof value === "string" && value.trim() !== ""
				? Number(value)
				: Number.NaN;
	return Number.isFinite(number) ? number : undefined;
}

function CostCalculatorHelperPanel({
	project,
	network,
	framework,
	type,
	field,
	fields,
	values,
	current,
	onUse,
}: FieldHelperPanelProps) {
	const { data: networkRead } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network),
	);
	const {
		data: { weightings },
	} = useSuspenseQuery(
		getGetNetworkSnapshotWeightingsSuspenseQueryOptions(project, network),
	);
	const length = fields.find((other) => other.name === "length");
	const maxHours = fields.find((other) => other.name === "max_hours");
	return (
		<CostCalculatorPanel
			framework={framework}
			type={type}
			field={field}
			current={current === null || current === undefined ? "" : String(current)}
			overnightCostSet={finiteIn(values, "overnight_cost") !== undefined}
			{...(length === undefined
				? {}
				: {
						length: {
							label: length.display_name,
							km:
								finiteIn(values, length.name) ?? (Number(length.default) || 0),
						},
					})}
			{...(maxHours === undefined
				? {}
				: {
						maxHours: {
							label: maxHours.display_name,
							hours:
								finiteIn(values, maxHours.name) ??
								(Number(maxHours.default) || 0),
						},
					})}
			timesteps={networkRead.timesteps ?? NONE}
			objective={weightings.objective}
			onUse={onUse}
		/>
	);
}

export const costCalculatorHelper: FieldHelper = {
	label: "Calculate",
	title: "Cost calculator",
	icon: CalculatorIcon,
	offers: (field) =>
		field.name === "capital_cost" && field.value_type === "float",
	Panel: CostCalculatorHelperPanel,
};
