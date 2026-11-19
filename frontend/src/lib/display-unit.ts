import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";

interface UnitField {
	unit: string | null;
	is_output: boolean;
}

export const inDegrees = (field: UnitField) =>
	field.is_output && field.unit === "radians";

export const displayUnit = (field: UnitField) =>
	inDegrees(field) ? "degrees" : field.unit;

export const toDegrees = (radians: number) => (radians * 180) / Math.PI;

export function degreesOf<T extends ExtendedFloat>(
	values: readonly T[],
): ExtendedFloat[] {
	return values.map((value) =>
		typeof value === "number" ? toDegrees(value) : value,
	);
}
