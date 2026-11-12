import { useLingui } from "@lingui/react/macro";

export function useOptionValueLabel() {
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
