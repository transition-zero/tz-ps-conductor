import { useLingui } from "@lingui/react/macro";
import type { SolveOptionCondition } from "@tz-ps-composer/sdk/generated/model";

/** An option's label as frontend/ writes it: its name in sentence case. */
export function optionLabel(name: string): string {
	const words = name.replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The design's words for the solvers and their algorithms; any other value reads as sent. */
export function useValueWords() {
	const { t } = useLingui();
	// Brand names, which are not translated.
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
