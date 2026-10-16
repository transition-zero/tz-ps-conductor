import { annuity } from "./annuity";

const HOURS_A_YEAR = 8760;

export interface CostInputs {
	overnight: number;
	// From the amount entered to the field's unit: the scale (thousands, millions)
	// times the per-unit conversion (1000 from per kW to per MW).
	unitFactor: number;
	ratePercent: number;
	lifetime: number;
	fom: { percent: number } | { amount: number };
	lengthKm?: number;
	// Omitted when the horizon is switched off.
	timesteps?: number;
}

export type CostResult =
	| { error: string }
	| {
			annuity: number;
			fom: number;
			annual: number;
			perRow: number;
			horizon: number;
			value: number;
	  };

export interface UnitChoice {
	label: string;
	factor: number;
}

export function significant(value: number): number {
	return Number(value.toPrecision(6));
}

// PyPSA solves a network with no time axis over one snapshot.
export function snapshotCount(timesteps: readonly string[]): number {
	return Math.max(timesteps.length, 1);
}

export function unitChoices(unit: string | null): UnitChoice[] {
	if (unit === null) {
		return [];
	}
	const per = unit.slice(unit.lastIndexOf("/") + 1);
	return per.startsWith("M") && per.length > 1
		? [
				{ label: `k${per.slice(1)}`, factor: 1000 },
				{ label: per, factor: 1 },
			]
		: [{ label: per, factor: 1 }];
}

export function calculateCost(inputs: CostInputs): CostResult {
	if (!(inputs.ratePercent > -100)) {
		return { error: "Discount rate must be more than -100 %." };
	}
	const factor = annuity(inputs.ratePercent / 100, inputs.lifetime);
	if (factor === undefined) {
		return { error: "Lifetime must be more than 0 years." };
	}
	const overnight = inputs.overnight * inputs.unitFactor;
	const fom =
		"percent" in inputs.fom
			? (overnight * inputs.fom.percent) / 100
			: inputs.fom.amount * inputs.unitFactor;
	const annual = overnight * factor + fom;
	const perRow = annual * (inputs.lengthKm ?? 1);
	const horizon =
		inputs.timesteps === undefined ? 1 : inputs.timesteps / HOURS_A_YEAR;
	const value = significant(perRow * horizon);
	if (!Number.isFinite(value)) {
		return { error: "The cost is too large." };
	}
	return {
		annuity: factor,
		fom,
		annual,
		perRow,
		horizon,
		value,
	};
}
