import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useId } from "react";
import { timestepKey } from "@/features/networks/time-axis/timesteps";
import { formatObjective, fullObjective } from "@/features/runs/utils";
import { cn } from "@/lib/utils";

// Past this many timesteps a cell stands for a run of them, and shows not converged
// when any of them did not.
const MAX_CELLS = 96;

function notConverged(stored: unknown): Set<string> {
	if (typeof stored !== "string") return new Set();
	try {
		const labels: unknown = JSON.parse(stored);
		return new Set(
			Array.isArray(labels)
				? labels.map((label) => timestepKey(String(label)))
				: [],
		);
	} catch {
		return new Set();
	}
}

function PowerFlowConvergenceError({ value }: { value: number }) {
	const { t, i18n } = useLingui();
	const full = fullObjective(value, i18n);
	const error = formatObjective(value, i18n);
	return (
		<span title={t`${full} MW`}>
			{t`Largest error where converged: ${error} MW`}
		</span>
	);
}

function PowerFlowConvergenceStrip({
	timesteps,
	missed,
	maxError,
}: {
	timesteps: readonly string[];
	missed: Set<string>;
	maxError: unknown;
}) {
	const { t, i18n } = useLingui();
	const converged = timesteps.map((label) => !missed.has(timestepKey(label)));
	const size = Math.ceil(timesteps.length / MAX_CELLS);
	const cells = Array.from(
		{ length: Math.ceil(timesteps.length / size) },
		(_, cell) => ({
			first: timesteps[cell * size] ?? "",
			ok: converged.slice(cell * size, (cell + 1) * size).every(Boolean),
		}),
	);
	const count = i18n.number(converged.filter(Boolean).length);
	const total = i18n.number(timesteps.length);
	return (
		<div className="flex flex-col gap-1.5">
			<div
				role="img"
				aria-label={t`${count} of ${total} timesteps converged`}
				className="grid gap-0.5"
				style={{
					gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))`,
				}}
			>
				{cells.map(({ first, ok }) => (
					<span
						key={first}
						data-converged={String(ok)}
						className={cn(
							"h-4 rounded-xs",
							ok ? "bg-success/70" : "bg-warning",
						)}
					/>
				))}
			</div>
			<div className="flex items-baseline justify-between gap-4 text-xs text-muted-foreground tabular-nums">
				<span>{timesteps[0]}</span>
				{typeof maxError === "number" && (
					<PowerFlowConvergenceError value={maxError} />
				)}
				<span>{timesteps.at(-1)}</span>
			</div>
		</div>
	);
}

export function PowerFlowConvergence({
	run,
	project,
	name,
}: {
	run: Run;
	project: string;
	name: string;
}) {
	const titleId = useId();
	const warning = run.warnings.find(({ type }) => type === "pf-not-converged");
	const versionId = run.output_version_id;
	const written = useQuery({
		...getGetNetworkQueryOptions(project, name, {
			version: versionId ?? "",
		}),
		staleTime: Number.POSITIVE_INFINITY,
		enabled: warning !== undefined && versionId != null,
	}).data;
	if (warning === undefined) return null;
	const timesteps = written?.timesteps ?? [];
	return (
		<section
			aria-labelledby={titleId}
			className="flex flex-col gap-2 rounded-lg bg-warning/10 px-3 py-2.5"
		>
			<p id={titleId} className="text-sm font-semibold text-warning-text">
				{warning.detail}
			</p>
			{timesteps.length > 0 && (
				<PowerFlowConvergenceStrip
					timesteps={timesteps}
					missed={notConverged(written?.metadata?.pf_not_converged)}
					maxError={written?.metadata?.pf_max_error}
				/>
			)}
		</section>
	);
}
