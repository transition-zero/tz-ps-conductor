import { useLingui } from "@lingui/react/macro";

export function useOptionLabel() {
	const { t } = useLingui();
	const labels: Record<string, string> = {
		solver: t`Solver`,
		algorithm: t`Algorithm`,
		threads: t`Threads`,
		crossover: t`Crossover`,
		time_limit: t`Time limit`,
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
		use_seed: t`Use seed`,
		distribute_slack: t`Distribute slack`,
		slack_weights: t`Slack weights`,
	};
	return (name: string) => {
		const words = name.replaceAll("_", " ");
		return labels[name] ?? words.charAt(0).toUpperCase() + words.slice(1);
	};
}
