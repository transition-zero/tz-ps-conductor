import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";

export type Messages = Readonly<Record<string, string>>;

// PyPSA defaults a GlobalConstraint's sense to `==`, so a CO2 limit left at the default
// holds emissions at the constant rather than capping them.
export function constraintAdvisories(
	componentType: string,
	fields: readonly FieldDescription[],
	texts: Readonly<Record<string, string>>,
): Messages {
	if (componentType !== "GlobalConstraint") {
		return {};
	}
	const effective = (name: string) => {
		const text = texts[name]?.trim() ?? "";
		return text !== ""
			? text
			: fields.find((field) => field.name === name)?.default;
	};
	return effective("type") === "primary_energy" && effective("sense") === "=="
		? { sense: "With == the total is held at the constant; a cap needs <=." }
		: {};
}
