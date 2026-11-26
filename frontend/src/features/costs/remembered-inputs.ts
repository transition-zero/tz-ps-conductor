export const SCALES = ["units", "thousands", "millions"] as const;

export type Scale = (typeof SCALES)[number];

export const SCALE_FACTORS: Record<Scale, number> = {
	units: 1,
	thousands: 1e3,
	millions: 1e6,
};

export type FomKind = "percent" | "amount";

export interface RememberedInputs {
	scale: Scale;
	per: string;
	rate: string;
	lifetime: string;
	fomKind: FomKind;
	fom: string;
}

const storageKey = (framework: string, type: string) =>
	`conductor.costs.rate-per-unit.${framework}/${type}`;

function isRemembered(value: unknown): value is RememberedInputs {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const record = value as Record<string, unknown>;
	return (
		SCALES.some((scale) => scale === record.scale) &&
		(record.fomKind === "percent" || record.fomKind === "amount") &&
		["per", "rate", "lifetime", "fom"].every(
			(key) => typeof record[key] === "string",
		)
	);
}

// A choice saved before `max_hours` was named "Duration" is read as its current label.
export function readRemembered(
	framework: string,
	type: string,
): RememberedInputs | undefined {
	try {
		const stored = localStorage.getItem(storageKey(framework, type));
		if (stored === null) {
			return undefined;
		}
		const parsed: unknown = JSON.parse(stored);
		return isRemembered(parsed)
			? { ...parsed, per: parsed.per.replace(/ × Max Hours$/, " × Duration") }
			: undefined;
	} catch {
		return undefined;
	}
}

export function remember(
	framework: string,
	type: string,
	inputs: RememberedInputs,
) {
	try {
		localStorage.setItem(storageKey(framework, type), JSON.stringify(inputs));
	} catch {
		// Storage can be full or blocked; the inputs are then not kept.
	}
}
