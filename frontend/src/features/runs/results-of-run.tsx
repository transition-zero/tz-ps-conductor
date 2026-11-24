import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { getGetRunQueryOptions } from "@tz-ps-conductor/sdk/generated/runs/runs";
import { shortId } from "#/lib/short-id";
import { formatSolveParam } from "./solve-options";

export function ResultsOfRun({ runId }: { runId: string }) {
	const run = useQuery(getGetRunQueryOptions(runId));
	const params = Object.entries(run.data?.solve_params ?? {});
	const options =
		run.data === undefined
			? ""
			: params.length === 0
				? " · default options"
				: ` · ${params.map(([name, value]) => `${name} ${formatSolveParam(value)}`).join(", ")}`;
	return (
		<span>
			Results of run{" "}
			<Link to="/runs/$id" params={{ id: runId }} className="text-link">
				{shortId(runId)}
			</Link>
			{options}
		</span>
	);
}
