import { useLingui } from "@lingui/react/macro";
import type { SolveOptionCondition } from "@tz-ps-composer/sdk/generated/model";

/** An option's label as frontend/ writes it: its name in sentence case. */
export function optionLabel(name: string): string {
	const words = name.replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

export function useBlockedNote() {
	const { t } = useLingui();
	return (condition: SolveOptionCondition) => {
		const name = optionLabel(condition.option).toLowerCase();
		const allowed = condition.values.map(String).join(t` or `);
		return t`Applies only when the ${name} is ${allowed}.`;
	};
}
