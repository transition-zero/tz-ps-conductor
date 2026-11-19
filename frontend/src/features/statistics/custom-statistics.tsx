import {
	CheckCircleIcon,
	DownloadSimpleIcon,
	PencilSimpleIcon,
	PlusIcon,
	TrashIcon,
	WarningCircleIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import type { DerivedValue } from "@tz-ps-conductor/sdk/generated/model/derivedValue";
import type { DerivedValueCells } from "@tz-ps-conductor/sdk/generated/model/derivedValueCells";
import type { DerivedValueResult } from "@tz-ps-conductor/sdk/generated/model/derivedValueResult";
import type { MeasureDescription } from "@tz-ps-conductor/sdk/generated/model/measureDescription";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { useWriteNetworkDerivedValues } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkMeasuresQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	getGetRunDerivedValuesQueryKey,
	getGetRunDerivedValuesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { useState } from "react";
import { followVersion } from "#/features/components/draft/store";
import { readProblem } from "#/features/forms/problem";
import { DeleteListedDialog } from "#/features/networks/delete-listed-dialog";
import { calledMeasures } from "#/features/networks/measures";
import { writeCsv } from "#/features/runs/cells";
import { pollWhile } from "#/features/runs/run-status";
import {
	isComputing,
	StillComputing,
	Unavailable,
} from "#/features/runs/still-computing";
import { seriesHeader } from "#/features/series/csv";
import { ifMatch } from "#/features/series/series-write";
import { ExpressionText } from "#/lib/expressions/expression-text";
import { saveFile } from "#/lib/save-file";
import { versionTitle } from "#/lib/version-title";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import { CustomStatisticPanel } from "./custom-statistic-panel";
import { Shaped } from "./statistic-value";

export function derivedValuesQueryOptions(
	runId: string | undefined,
	versionId: string | null | undefined,
	enabled: boolean,
) {
	return {
		...getGetRunDerivedValuesQueryOptions(runId ?? "", {
			query: {
				queryKey: [...getGetRunDerivedValuesQueryKey(runId ?? ""), versionId],
				refetchInterval: pollWhile(isComputing),
			},
		}),
		enabled,
	};
}

export function CustomStatistics({
	network,
	runId,
}: {
	network: Network;
	runId: string | undefined;
}) {
	const saved = network.derived_values ?? [];
	const [panel, setPanel] = useState<"new" | DerivedValue | undefined>(
		undefined,
	);
	const [deleting, setDeleting] = useState<DerivedValue | undefined>(undefined);
	const write = useWriteNetworkDerivedValues({
		request: { headers: ifMatch(network.version_id) },
	});
	const deleteStatistic = async (name: string) => {
		const written = await write.mutateAsync({
			project: network.project,
			name: network.name,
			data: {
				derived_values: saved.filter((one) => one.name !== name),
				title: versionTitle("Delete", "custom statistic", name),
			},
		});
		await followVersion(
			network.project,
			network.name,
			network.version_id,
			written,
		);
	};
	const results = useQuery(
		derivedValuesQueryOptions(
			runId,
			network.version_id,
			runId !== undefined && (saved.length > 0 || panel !== undefined),
		),
	);
	const measures = useQuery(
		getGetFrameworkMeasuresQueryOptions(network.framework),
	).data;
	const worked = results.data?.derived_values;
	const failure =
		results.error === null
			? undefined
			: (readProblem(results.error)?.detail ??
				"Could not work out the custom statistics.");

	return (
		<PageSection
			title="Custom statistics"
			actions={
				<Button variant="outline" size="sm" onClick={() => setPanel("new")}>
					<PlusIcon data-icon="inline-start" />
					Add custom statistic
				</Button>
			}
		>
			{failure !== undefined && (
				<Alert variant="destructive">
					<AlertDescription>{failure}</AlertDescription>
				</Alert>
			)}
			{results.data !== undefined && saved.length > 0 && (
				<>
					<StillComputing measures={results.data.measures_computing} />
					<Unavailable measures={results.data.measures_unavailable} />
				</>
			)}
			{saved.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					No custom statistics. A custom statistic is a formula over a solve's
					results, such as a capacity factor.
				</p>
			) : (
				<ul aria-label="Custom statistics" className="flex flex-col gap-4">
					{saved.map((statistic) => (
						<CustomStatistic
							key={statistic.name}
							runId={runId}
							statistic={statistic}
							result={worked?.find(({ name }) => name === statistic.name)}
							timesteps={results.data?.timesteps ?? []}
							measures={measures}
							onEdit={() => setPanel(statistic)}
							onDelete={() => setDeleting(statistic)}
						/>
					))}
				</ul>
			)}
			<CustomStatisticPanel
				network={network}
				runId={runId}
				isLive={results.data?.is_live}
				editing={panel === "new" ? undefined : panel}
				open={panel !== undefined}
				onOpenChange={(open) => {
					if (!open) {
						setPanel(undefined);
					}
				}}
				onDelete={deleteStatistic}
			/>
			<DeleteListedDialog
				network={network}
				name={deleting?.name}
				noun="custom statistic"
				write={deleteStatistic}
				onClose={() => setDeleting(undefined)}
			/>
		</PageSection>
	);
}

function CustomStatistic({
	runId,
	statistic: { name, expression, unit, description },
	result,
	timesteps,
	measures,
	onEdit,
	onDelete,
}: {
	runId: string | undefined;
	statistic: DerivedValue;
	result: DerivedValueResult | undefined;
	timesteps: readonly string[];
	measures: Parameters<typeof calledMeasures>[0];
	onEdit: () => void;
	onDelete: () => void;
}) {
	const value = result?.value ?? null;
	const problem = result?.problem ?? null;
	return (
		<li>
			<section
				aria-label={name}
				className="flex flex-col gap-2 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
			>
				<header className="flex flex-wrap items-start gap-x-3 gap-y-1">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<h3 className="flex items-center gap-2 font-medium">
							{name}
							{result !== undefined &&
								(problem === null ? (
									<CheckCircleIcon
										role="img"
										aria-label="Worked out"
										className="size-4 text-success"
									/>
								) : (
									<WarningCircleIcon
										role="img"
										aria-label="Has an error"
										className="size-4 text-destructive"
									/>
								))}
							{value === null && unit !== undefined && unit !== "" && (
								<span className="font-normal text-muted-foreground text-xs">
									{unit}
								</span>
							)}
						</h3>
						<code className="whitespace-pre-wrap break-words font-mono text-muted-foreground text-xs">
							<ExpressionText text={expression} />
						</code>
						<CalledUnits called={calledMeasures(measures, expression)} />
						{description !== undefined && description !== "" && (
							<p className="text-muted-foreground text-sm">{description}</p>
						)}
					</div>
					{value !== null && runId !== undefined && (
						<Button
							variant="outline"
							size="sm"
							onClick={() =>
								saveFile(
									`run-${runId}-${name}.csv`,
									new Blob([derivedCsv(name, unit ?? "", value, timesteps)], {
										type: "text/csv",
									}),
								)
							}
						>
							<DownloadSimpleIcon data-icon="inline-start" />
							Download CSV
						</Button>
					)}
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`Edit ${name}`}
						onClick={onEdit}
					>
						<PencilSimpleIcon />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`Delete ${name}`}
						onClick={onDelete}
					>
						<TrashIcon />
					</Button>
				</header>
				{problem !== null ? (
					<p className="text-destructive text-sm">{problem.message}</p>
				) : (
					value !== null && (
						<Shaped
							name={name}
							unit={unit ?? ""}
							value={value}
							timesteps={timesteps}
						/>
					)
				)}
			</section>
		</li>
	);
}

function CalledUnits({ called }: { called: readonly MeasureDescription[] }) {
	if (called.length === 0) {
		return null;
	}
	return (
		<ul
			aria-label="Units"
			className="flex flex-wrap gap-x-3 text-muted-foreground text-xs"
		>
			{called.map(({ name, unit }) => (
				<li key={name}>
					<span className="font-mono">{name}</span> {unit}
				</li>
			))}
		</ul>
	);
}

function derivedCsv(
	name: string,
	unit: string,
	value: DerivedValueCells,
	timesteps: readonly string[],
): string {
	const header = seriesHeader(name, unit === "" ? null : unit);
	const byComponent = value.dimensions.includes("components");
	const overTime = value.dimensions.includes("time");
	if (byComponent && overTime) {
		return writeCsv(
			[
				"timestep",
				...value.rows.map((row) =>
					seriesHeader(row.component ?? "", unit === "" ? null : unit),
				),
			],
			timesteps.map((timestep, index) => [
				timestep,
				...value.rows.map((row) => row.values?.[index] ?? null),
			]),
		);
	}
	if (overTime) {
		const values = value.rows[0]?.values ?? [];
		return writeCsv(
			["timestep", header],
			timesteps.map((timestep, index) => [timestep, values[index] ?? null]),
		);
	}
	if (byComponent) {
		return writeCsv(
			["component", header],
			value.rows.map((row) => [row.component, row.total]),
		);
	}
	return writeCsv([header], [[value.rows[0]?.total ?? null]]);
}
