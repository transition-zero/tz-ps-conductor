import { formatNumber } from "#/lib/format-number";

export function displayValue(value: unknown): string {
	if (typeof value === "number") {
		return formatNumber(value);
	}
	if (typeof value === "object" && value !== null) {
		return `curve · ${Object.keys(value).length} points`;
	}
	return String(value);
}

export function shownValue(value: unknown): string {
	if (value === null || value === undefined) {
		return "default";
	}
	if (typeof value === "number") {
		return formatNumber(value);
	}
	return typeof value === "object" ? "curve" : String(value);
}
