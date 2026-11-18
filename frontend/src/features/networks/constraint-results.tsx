import { useQuery } from "@tanstack/react-query";
import type { ConstraintResult } from "@tz-ps-conductor/sdk/generated/model";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getGetNetworkResultsQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import type { ReactNode } from "react";
import { readProblem } from "#/features/forms/problem";
import { formatCell } from "#/features/runs/cells";
import { Button } from "#/ui/components/button";
import { BindingSummary } from "./constraint-cells";

const GLOBAL_CONSTRAINTS = "global_constraints";

// With no `version`, the network's latest results, read only once `results_run_id`
// says there are some. A 409 is a version with no solve, not a failure.
export function useConstraintResults(
	network: Pick<Network, "project" | "name" | "framework" | "results_run_id">,
	version?: string,
) {
	const enabled = version !== undefined || network.results_run_id != null;
	const query = useQuery({
		...getGetNetworkResultsQueryOptions(network.project, network.name, {
			series: false,
			...(version !== undefined && { version }),
		}),
		enabled,
	});
	const results = enabled && !query.isError ? query.data : undefined;
	const globals = results?.global_constraints ?? [];
	const type = useQuery({
		...getGetFrameworkComponentTypeQueryOptions(
			network.framework,
			GLOBAL_CONSTRAINTS,
		),
		enabled: globals.length > 0,
	});
	const problem = readProblem(query.error);
	return {
		results,
		globals,
		globalUnit: type.data?.fields.find(({ name }) => name === "mu")?.unit,
		failure:
			query.error !== null && problem?.status !== 409
				? (problem?.detail ?? "Could not read the constraints' results.")
				: undefined,
	};
}

const FIGURES = ["Value", "Slack", "Dual"] as const;

function figure(
	cell: ConstraintResult["value"],
	unit?: string | null,
): ReactNode {
	if (typeof cell === "object" && cell !== null) {
		return null;
	}
	const text = formatCell(cell);
	return cell === null || unit == null ? text : `${text} ${unit}`;
}

export function ConstraintFigures({
	result,
	dualUnit,
	onOpenCells,
}: {
	result: ConstraintResult | undefined;
	dualUnit?: string | null;
	onOpenCells?: () => void;
}) {
	const cells = [
		result && figure(result.value),
		result && figure(result.slack),
		result && figure(result.dual, dualUnit),
	];
	const stored =
		result !== undefined &&
		typeof result.binding !== "boolean" &&
		result.binding.rows.length > 0;
	return (
		<dl
			aria-label="Results"
			className="grid shrink-0 grid-cols-[6rem_6rem_6rem_14rem] gap-x-4 text-right tabular-nums"
		>
			{FIGURES.map((label, index) => (
				<div key={label}>
					<dt className="text-muted-foreground text-xs">{label}</dt>
					<dd className="min-h-5">{cells[index]}</dd>
				</div>
			))}
			<div>
				<dt className="text-muted-foreground text-xs">Binding</dt>
				<dd className="flex min-h-5 items-center justify-end gap-2">
					{result !== undefined && <BindingSummary binding={result.binding} />}
					{stored && onOpenCells !== undefined && (
						<Button variant="outline" size="sm" onClick={onOpenCells}>
							Cells
						</Button>
					)}
				</dd>
			</div>
		</dl>
	);
}
