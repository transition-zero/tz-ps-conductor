import { useQuery } from "@tanstack/react-query";
import type { NetworkMetadata } from "@tz-ps-conductor/sdk/generated/model/networkMetadata";
import type { Run } from "@tz-ps-conductor/sdk/generated/model/run";
import { cn } from "cn";
import { timestepKey } from "#/features/networks/timesteps";
import {
	type VersionRef,
	versionBodyQueryOptions,
} from "#/features/versions/version-body";
import { PageSection } from "#/ui/components/page-header";
import { formatObjective, fullObjective } from "./run-format";

const NO_VERSION: VersionRef = { project: "", network: "", version: "" };

// Past this many timesteps a cell stands for a run of them, and shows not converged
// when any of them did not.
const MAX_CELLS = 96;

function formatError(value: number): string {
	if (value === 0 || value >= 1e-3) {
		return formatObjective(value);
	}
	const [mantissa = "", exponent = "0"] = value.toExponential(3).split("e");
	return `${Number(mantissa)}e${exponent}`;
}

function notConverged(metadata: NetworkMetadata | undefined): Set<string> {
	const stored = metadata?.pf_not_converged;
	if (typeof stored !== "string") {
		return new Set();
	}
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

function ConvergenceStrip({
	timesteps,
	missed,
}: {
	timesteps: readonly string[];
	missed: Set<string>;
}) {
	const converged = timesteps.map((label) => !missed.has(timestepKey(label)));
	const size = Math.ceil(timesteps.length / MAX_CELLS);
	const cells = Array.from(
		{ length: Math.ceil(timesteps.length / size) },
		(_, cell) => ({
			first: timesteps[cell * size] ?? "",
			ok: converged.slice(cell * size, (cell + 1) * size).every(Boolean),
		}),
	);
	const count = converged.filter(Boolean).length;
	return (
		<div className="flex flex-col gap-1">
			<div
				role="img"
				aria-label={`${count} of ${timesteps.length} timesteps converged`}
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
							"h-5 rounded-sm",
							ok ? "bg-primary" : "bg-warning-accent",
						)}
					/>
				))}
			</div>
			<div className="flex justify-between font-mono text-muted-foreground text-xs">
				<span>{timesteps[0]}</span>
				<span>{timesteps[timesteps.length - 1]}</span>
			</div>
		</div>
	);
}

export function PowerFlowConvergence({
	run,
	written,
}: {
	run: Run;
	written: VersionRef | undefined;
}) {
	const warning = run.warnings.find(({ type }) => type === "pf-not-converged");
	const output = useQuery({
		...versionBodyQueryOptions(written ?? NO_VERSION),
		enabled: warning !== undefined && written !== undefined,
	});
	if (warning === undefined) {
		return null;
	}
	const timesteps = output.data?.timesteps ?? [];
	const maxError = output.data?.metadata?.pf_max_error;
	return (
		<PageSection
			title="Convergence by timestep"
			className="rounded-xl border p-4"
		>
			{timesteps.length > 0 && (
				<ConvergenceStrip
					timesteps={timesteps}
					missed={notConverged(output.data?.metadata)}
				/>
			)}
			<p className="text-sm">{warning.detail}</p>
			{typeof maxError === "number" && (
				<dl className="flex gap-2 text-sm">
					<dt className="text-muted-foreground">
						Largest error where converged
					</dt>
					<dd className="tabular-nums" title={`${fullObjective(maxError)} MW`}>
						{formatError(maxError)} MW
					</dd>
				</dl>
			)}
		</PageSection>
	);
}
