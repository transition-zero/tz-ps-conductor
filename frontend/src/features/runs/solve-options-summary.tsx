import { useLingui } from "@lingui/react/macro";
import type {
	RunCreateSolveParams,
	RunMethod,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	findSolverOption,
	fullNumber,
	valueLabelOf,
} from "@/features/runs/utils";

export function SolveOptionsSummary({
	method,
	params = {},
	labelledBy,
}: {
	method: RunMethod;
	params: RunCreateSolveParams | undefined;
	labelledBy: string;
}) {
	const { t, i18n } = useLingui();
	const solver = findSolverOption(method.options);
	const solverValue = solver && (params[solver.name] ?? solver.default);
	const namesSolver = solver !== undefined && solverValue != null;
	const chosen = Object.entries(params).filter(
		([key]) => !namesSolver || key !== solver?.name,
	);
	const scalar = (value: unknown) =>
		typeof value === "number" ? fullNumber(value, i18n) : String(value);
	const text = (value: unknown) =>
		typeof value === "object" && value !== null
			? Object.entries(value)
					.map(([key, each]) => `${key}=${scalar(each)}`)
					.join(", ")
			: scalar(value);
	return (
		<fieldset
			aria-labelledby={labelledBy}
			className="flex flex-col gap-1.5 rounded-lg border border-border-strong px-3.5 py-3"
		>
			<div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
				<span>{method.label}</span>
				{namesSolver && (
					<>
						<span aria-hidden>·</span>
						<span>{valueLabelOf(solver, String(solverValue))}</span>
					</>
				)}
				{chosen.length > 0 && (
					<>
						<span aria-hidden>·</span>
						<ul className="contents">
							{chosen.map(([key, value]) => (
								<li
									key={key}
									className="rounded-sm bg-muted px-1.5 py-0.5 text-xs tabular-nums"
								>
									<span className="text-muted-foreground">{key}</span>{" "}
									{text(value)}
								</li>
							))}
						</ul>
					</>
				)}
			</div>
			<p className="text-muted-foreground text-xs">
				{t`The options set on the Solve page. Change them there.`}
			</p>
		</fieldset>
	);
}
