import { useLingui } from "@lingui/react/macro";
import type { SolveOptionCondition } from "@tz-ps-composer/sdk/generated/model";

export function optionLabel(name: string): string {
	const words = name.replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

export function useValueWords() {
	const { t } = useLingui();
	const words: Record<string, string> = {
		highs: "HiGHS",
		gurobi: "Gurobi",
		cplex: "CPLEX",
		simplex: t`Simplex`,
		ipm: t`Interior point (ipm)`,
		hipo: t`HiPO interior point (hipo)`,
		pdlp: t`First-order PDLP (pdlp)`,
	};
	return (value: string) => words[value] ?? value;
}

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
