import { useLingui } from "@lingui/react/macro";
import type { SolveOptionCondition } from "@tz-ps-composer/sdk/generated/model";

// Brand names, which are not translated.
const SOLVER_NAMES: Record<string, string> = {
	highs: "HiGHS",
	gurobi: "Gurobi",
	cplex: "CPLEX",
};

/** The design's words for PyPSA's options and their values; a name it has no word for reads as written. */
export function useOptionWords() {
	const { t } = useLingui();
	const labels: Record<string, string> = {
		solver: t`Solver`,
		algorithm: t`Method`,
		threads: t`Threads`,
		crossover: t`Crossover`,
		time_limit: t`Time limit (s)`,
		mip_gap: t`MIP gap`,
		solver_options: t`Solver options`,
		pass_names_to_solver: t`Pass names to solver`,
		limits_as_bounds: t`Limits as bounds`,
		sparse_kirchhoff: t`Sparse Kirchhoff`,
		include_objective_constant: t`Include objective constant`,
		linearized_unit_commitment: t`Linearised unit commitment`,
		transmission_losses: t`Transmission losses`,
		assign_all_duals: t`Assign all duals`,
		compute_infeasibilities: t`Compute infeasibilities`,
		x_tol: t`Mismatch tolerance`,
		use_seed: t`Start from stored voltages`,
		distribute_slack: t`Distribute slack`,
		slack_weights: t`Slack weights`,
	};
	const values: Record<string, string> = {
		...SOLVER_NAMES,
		simplex: t`Simplex`,
		ipm: t`Interior point (ipm)`,
		hipo: t`HiPO interior point (hipo)`,
		pdlp: t`First-order PDLP (pdlp)`,
	};
	const label = (name: string) => {
		const words = name.replaceAll("_", " ");
		return labels[name] ?? words.charAt(0).toUpperCase() + words.slice(1);
	};
	const value = (raw: string) => values[raw] ?? raw;
	return {
		label,
		value,
		blocked: (condition: SolveOptionCondition) => {
			const [only] = condition.values;
			if (condition.values.length === 1 && typeof only === "boolean") {
				const name = label(condition.option);
				return only
					? t`Applies only when ${name} is on.`
					: t`Applies only when ${name} is off.`;
			}
			const name = label(condition.option).toLowerCase();
			const allowed = condition.values
				.map((each) => value(String(each)))
				.join(t` or `);
			return t`Applies only when the ${name} is ${allowed}.`;
		},
	};
}
