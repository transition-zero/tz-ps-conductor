import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
	type VersionRef,
	versionBodyQueryOptions,
} from "#/features/versions/version-body";
import { formatCount, formatNumber } from "#/lib/format-number";
import { saveFile } from "#/lib/save-file";
import type { CellValues, ConstraintResult } from "#/sdk/generated/model";
import { getGetNetworkResultsQueryOptions } from "#/sdk/generated/networks/networks";
import { getGetFrameworkComponentTypeQueryOptions } from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import {
	Sheet,
	SheetContent,
	SheetHeader,
	SheetTitle,
} from "#/ui/components/sheet";
import { formatCell, ShapedTable, writeCsv } from "./cells";

const GLOBAL_CONSTRAINTS = "global_constraints";

const HEAD = "px-3 py-2 font-normal";
const CELL = "px-3 py-1.5";

export function RunConstraints({
	runId,
	solved,
}: {
	runId: string;
	solved: VersionRef;
}) {
	const results = useQuery(
		getGetNetworkResultsQueryOptions(solved.project, solved.network, {
			version: solved.version,
			series: false,
		}),
	);
	const [open, setOpen] = useState<ConstraintResult>();
	if (results.data === undefined) {
		return null;
	}
	const { constraints = [], snapshots, outputs } = results.data;
	const mu = outputs[GLOBAL_CONSTRAINTS]?.mu ?? {};
	if (constraints.length === 0 && Object.keys(mu).length === 0) {
		return <p className="text-muted-foreground text-sm">No constraints.</p>;
	}
	return (
		<div className="flex flex-col gap-4">
			{constraints.length > 0 && (
				<PageSection title="Constraints">
					<div className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
						<table aria-label="Constraints" className="w-full text-sm">
							<thead className="text-muted-foreground text-xs uppercase tracking-wide">
								<tr>
									<th scope="col" className={`${HEAD} text-start`}>
										Name
									</th>
									<th scope="col" className={`${HEAD} text-end`}>
										Dual
									</th>
									<th scope="col" className={`${HEAD} text-start`}>
										<span className="sr-only">Binding</span>
									</th>
									<th scope="col" className={HEAD}>
										<span className="sr-only">Cells</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{constraints.map((constraint) => (
									<tr key={constraint.name} className="border-t">
										<th
											scope="row"
											className={`${CELL} text-start font-mono font-normal`}
										>
											{constraint.name}
										</th>
										<td className={`${CELL} text-end tabular-nums`}>
											{typeof constraint.dual === "number"
												? formatNumber(constraint.dual)
												: "—"}
										</td>
										<td className={CELL}>
											<BindingSummary binding={constraint.binding} />
										</td>
										<td className={`${CELL} text-end`}>
											{typeof constraint.binding !== "boolean" && (
												<Button
													variant="outline"
													size="sm"
													onClick={() => setOpen(constraint)}
												>
													Cells
												</Button>
											)}
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</PageSection>
			)}
			{Object.keys(mu).length > 0 && (
				<GlobalConstraints solved={solved} mu={mu} />
			)}
			<Sheet
				open={open !== undefined}
				onOpenChange={(next) => !next && setOpen(undefined)}
			>
				<SheetContent className="w-full gap-3 sm:max-w-lg">
					{open !== undefined && (
						<ConstraintCells
							runId={runId}
							constraint={open}
							timesteps={snapshots}
						/>
					)}
				</SheetContent>
			</Sheet>
		</div>
	);
}

function noun(dimensions: CellValues["dimensions"]) {
	if (!dimensions.includes("components")) {
		return "hours";
	}
	return dimensions.includes("time") ? "cells" : "components";
}

function BindingSummary({ binding }: Pick<ConstraintResult, "binding">) {
	if (typeof binding === "boolean") {
		return binding && <Badge variant="secondary">Binding</Badge>;
	}
	const binds = binding.rows.reduce((sum, row) => sum + row.total, 0);
	const cells = binding.rows.reduce(
		(sum, row) =>
			sum + (row.values?.filter((value) => value !== null).length ?? 1),
		0,
	);
	return (
		<Badge variant={binds === 0 ? "outline" : "secondary"}>
			Binding in {formatCount(binds)} of {formatCount(cells)}{" "}
			{noun(binding.dimensions)}
		</Badge>
	);
}

const formatBinding = (cell: unknown) =>
	cell === null || cell === undefined
		? formatCell(cell)
		: cell === 1
			? "Binding"
			: "";

function ConstraintCells({
	runId,
	constraint: { name, dual, binding },
	timesteps,
}: {
	runId: string;
	constraint: ConstraintResult;
	timesteps: readonly string[];
}) {
	if (typeof binding === "boolean") {
		return null;
	}
	const duals = typeof dual === "object" && dual !== null ? dual.rows : [];
	return (
		<>
			<SheetHeader className="flex-row items-center justify-between gap-3 pe-12">
				<SheetTitle className="font-mono">{name}</SheetTitle>
				<Button
					variant="outline"
					size="sm"
					onClick={() =>
						saveFile(
							`run-${runId}-${name}.csv`,
							new Blob([cellsCsv(binding, duals, timesteps)], {
								type: "text/csv",
							}),
						)
					}
				>
					<DownloadSimpleIcon data-icon="inline-start" />
					Download CSV
				</Button>
			</SheetHeader>
			<div className="min-h-0 overflow-auto px-4 pb-4">
				<ShapedTable
					label={name}
					dimensions={binding.dimensions}
					timesteps={timesteps}
					columns={[
						{
							key: "dual",
							header: "Dual",
							rows: duals,
							format: (cell) => formatCell(cell),
						},
						{
							key: "binding",
							header: "Binding",
							rows: binding.rows,
							format: formatBinding,
						},
					]}
				/>
			</div>
		</>
	);
}

function cellsCsv(
	binding: CellValues,
	duals: CellValues["rows"],
	timesteps: readonly string[],
): string {
	const byComponent = binding.dimensions.includes("components");
	const overTime = binding.dimensions.includes("time");
	const dualOf = (component: string | null) =>
		duals.find((row) => row.component === component);
	const rows = binding.rows.flatMap((row) => {
		const dualRow = dualOf(row.component);
		if (!overTime) {
			return [[row.component, dualRow?.total ?? null, row.total]];
		}
		return timesteps.map((timestep, index) => [
			...(byComponent ? [row.component] : []),
			timestep,
			dualRow?.values?.[index] ?? null,
			row.values?.[index] ?? null,
		]);
	});
	return writeCsv(
		[
			...(byComponent ? ["component"] : []),
			...(overTime ? ["timestep"] : []),
			"dual",
			"binding",
		],
		rows,
	);
}

function GlobalConstraints({
	solved,
	mu,
}: {
	solved: VersionRef;
	mu: Record<string, number | number[]>;
}) {
	const network = useQuery(versionBodyQueryOptions(solved));
	const framework = network.data?.framework;
	const type = useQuery({
		...getGetFrameworkComponentTypeQueryOptions(
			framework ?? "",
			GLOBAL_CONSTRAINTS,
		),
		enabled: framework !== undefined,
	});
	const unit = type.data?.fields.find(({ name }) => name === "mu")?.unit;
	return (
		<PageSection title="Global constraints">
			<div className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
				<table aria-label="Global constraints" className="w-full text-sm">
					<thead className="text-muted-foreground text-xs">
						<tr>
							<th
								scope="col"
								className={`${HEAD} text-start uppercase tracking-wide`}
							>
								Name
							</th>
							<th scope="col" className={`${HEAD} text-end`}>
								<span className="block uppercase tracking-wide">Dual</span>
								{unit != null && <span className="block">{unit}</span>}
							</th>
						</tr>
					</thead>
					<tbody>
						{Object.entries(mu).map(([name, value]) => (
							<tr key={name} className="border-t">
								<th
									scope="row"
									className={`${CELL} text-start font-mono font-normal`}
								>
									{name}
								</th>
								<td className={`${CELL} text-end tabular-nums`}>
									{typeof value === "number" ? formatNumber(value) : "—"}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</PageSection>
	);
}
