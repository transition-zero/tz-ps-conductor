import { annuity } from "./annuity";

const HOURS_A_YEAR = 8760;

export interface CostPart {
	overnight: number;
	// From the amount entered to the field's unit: the scale (thousands, millions)
	// times the per-unit conversion (1000 from per kW to per MW).
	unitFactor: number;
	// The amount is per energy unit, so the row's Max Hours turns it into per power.
	byMaxHours?: boolean;
	lifetime: number;
	fom: { percent: number } | { amount: number };
}

export interface CostInputs {
	rate: number;
	parts: readonly CostPart[];
	lengthKm?: number;
	maxHours?: number;
	// The hours the solve covers; omitted when the horizon is switched off.
	hours?: number;
}

export interface PartResult {
	annuity: number;
	fom: number;
	annual: number;
}

export type CostResult =
	| { error: string }
	| {
			parts: PartResult[];
			annual: number;
			perRow: number;
			horizon: number;
			value: number;
	  };

export interface UnitChoice {
	label: string;
	factor: number;
	unit: string;
	byMaxHours?: true;
}

export function significant(value: number): number {
	return Number(value.toPrecision(6));
}

// PyPSA solves a network with no time axis over one snapshot.
export function snapshotCount(timesteps: readonly string[]): number {
	return Math.max(timesteps.length, 1);
}

// PyPSA weighs each snapshot's operating cost by its objective weighting, so the solve
// covers their sum in hours. Without one weighting per timestep, each counts as one hour.
export function horizonHours(
	timesteps: readonly string[],
	objective: readonly number[] | undefined,
): number {
	return objective !== undefined &&
		timesteps.length > 0 &&
		objective.length === timesteps.length
		? objective.reduce((sum, weight) => sum + weight, 0)
		: snapshotCount(timesteps);
}

export function unitChoices(
	unit: string | null,
	{ maxHours = false }: { maxHours?: boolean } = {},
): UnitChoice[] {
	if (unit === null) {
		return [];
	}
	const per = unit.slice(unit.lastIndexOf("/") + 1);
	const scaled =
		per.startsWith("M") && per.length > 1
			? [
					{ label: `k${per.slice(1)}`, factor: 1000 },
					{ label: per, factor: 1 },
				]
			: [{ label: per, factor: 1 }];
	const choices = scaled.map(({ label, factor }) => ({
		label,
		factor,
		unit: label,
	}));
	return maxHours && per.endsWith("W")
		? [
				...choices,
				...choices.map(({ label, factor }) => ({
					label: `${label}h × Max Hours`,
					factor,
					unit: `${label}h`,
					byMaxHours: true as const,
				})),
			]
		: choices;
}

export const LIFETIME_NOT_POSITIVE = "Lifetime must be more than 0 years.";

export function calculateCost(inputs: CostInputs): CostResult {
	if (!(inputs.rate > -1)) {
		return { error: "Discount rate must be more than -1." };
	}
	const parts: PartResult[] = [];
	for (const part of inputs.parts) {
		const factor = annuity(inputs.rate, part.lifetime);
		if (factor === undefined) {
			return { error: LIFETIME_NOT_POSITIVE };
		}
		if (part.byMaxHours === true && !((inputs.maxHours ?? 0) > 0)) {
			return { error: "Max Hours must be more than 0." };
		}
		const unitFactor =
			part.unitFactor * (part.byMaxHours === true ? (inputs.maxHours ?? 1) : 1);
		const overnight = part.overnight * unitFactor;
		const fom =
			"percent" in part.fom
				? (overnight * part.fom.percent) / 100
				: part.fom.amount * unitFactor;
		parts.push({ annuity: factor, fom, annual: overnight * factor + fom });
	}
	const annual = parts.reduce((sum, part) => sum + part.annual, 0);
	const perRow = annual * (inputs.lengthKm ?? 1);
	const horizon = inputs.hours === undefined ? 1 : inputs.hours / HOURS_A_YEAR;
	const value = perRow * horizon;
	if (!Number.isFinite(value)) {
		return { error: "The cost is too large." };
	}
	return { parts, annual, perRow, horizon, value };
}
