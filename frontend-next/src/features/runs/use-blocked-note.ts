import { useLingui } from "@lingui/react/macro";
import type { SolveOptionCondition } from "@tz-ps-composer/sdk/generated/model";
import { optionLabel } from "./option-label";
import { useValueWords } from "./use-value-words";

export function useBlockedNote() {
	const { t } = useLingui();
	const valueWords = useValueWords();
	return (condition: SolveOptionCondition) => {
		const name = optionLabel(condition.option).toLowerCase();
		const allowed = condition.values
			.map((each) => valueWords(String(each)))
			.join(t` or `);
		return t`Applies only when the ${name} is ${allowed}.`;
	};
}
