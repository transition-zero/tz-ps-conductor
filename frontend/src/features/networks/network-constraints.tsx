import {
	CheckIcon,
	PencilSimpleIcon,
	PlusIcon,
	TrashIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import type { CheckedConstraint } from "@tz-ps-conductor/sdk/generated/model/checkedConstraint";
import type { Constraint } from "@tz-ps-conductor/sdk/generated/model/constraint";
import type { ConstraintResult } from "@tz-ps-conductor/sdk/generated/model/constraintResult";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { useWriteNetworkConstraints } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useState } from "react";
import { capabilitiesQueryOptions } from "#/features/capabilities/capabilities";
import { followVersion } from "#/features/components/draft/store";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { track } from "#/features/product-tips/track";
import { ResultsOfRun } from "#/features/runs/results-of-run";
import { ifMatch } from "#/features/series/series-write";
import { ExpressionText } from "#/lib/expressions/expression-text";
import { plural } from "#/lib/format-number";
import { versionTitle } from "#/lib/version-title";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import { Sheet, SheetContent } from "#/ui/components/sheet";
import { ConstraintCells } from "./constraint-cells";
import {
	constraintCheckQueryOptions,
	errorsOf,
	warningsOf,
} from "./constraint-check";
import { ConstraintFigures, useConstraintResults } from "./constraint-results";
import { DeleteListedDialog } from "./delete-listed-dialog";
import { ConstraintDialog } from "./edit-constraint-dialog";

export function NetworkConstraints({
	network,
	version,
}: {
	network: Network;
	// Read-only, with the results of this version.
	version?: string;
}) {
	const readOnly = version !== undefined;
	const constraints = network.constraints ?? [];
	const { results, globals, globalUnit, failure } = useConstraintResults(
		network,
		version,
	);
	const { data: capability } = useQuery(capabilitiesQueryOptions());
	const runValues = capability?.run_measures;
	const [opened, setOpened] = useState<ConstraintResult | undefined>(undefined);
	const resultOf = (name: string) =>
		results?.constraints?.find((result) => result.name === name);
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<Constraint | undefined>(undefined);
	const [deleting, setDeleting] = useState<Constraint | undefined>(undefined);
	const write = useWriteNetworkConstraints({
		request: { headers: ifMatch(network.version_id) },
	});
	const framework = useQuery(getGetFrameworkQueryOptions(network.framework));
	const supported = framework.data?.supports_constraints === true;
	const check = useQuery({
		...constraintCheckQueryOptions(network, constraints),
		enabled: supported && !readOnly && constraints.length > 0,
	});

	const missingNote = (name: string) =>
		results !== undefined &&
		resultOf(name) === undefined &&
		runValues?.is_available === false ? (
			<span className="max-w-64 text-muted-foreground text-xs">
				{runValues.detail}
			</span>
		) : undefined;

	if (
		!supported ||
		(readOnly && constraints.length === 0 && globals.length === 0)
	) {
		return null;
	}

	return (
		<PageSection
			title="Constraints"
			actions={
				!readOnly && (
					<Button variant="outline" size="sm" onClick={() => setAdding(true)}>
						<PlusIcon data-icon="inline-start" />
						Add constraint
					</Button>
				)
			}
		>
			{failure !== undefined && (
				<p className="text-destructive text-sm">{failure}</p>
			)}
			{results !== undefined &&
				network.results_run_id != null &&
				constraints.length + globals.length > 0 && (
					<p className="text-muted-foreground text-sm">
						<ResultsOfRun runId={network.results_run_id} />
					</p>
				)}
			{constraints.length === 0 && globals.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					No constraints. A constraint is a linear expression a solve holds,
					such as a cap on gas output.
				</p>
			) : (
				<ul aria-label="Constraints" className="divide-y rounded-lg border">
					{constraints.map((constraint, index) => (
						<li
							key={constraint.name}
							className="flex flex-col gap-1 px-3 py-2 text-sm"
						>
							<div className="flex flex-wrap items-start gap-x-3 gap-y-1">
								<span className="flex min-w-0 grow items-center gap-2">
									<span className="font-medium">{constraint.name}</span>
									<CheckState
										checked={
											check.isPlaceholderData
												? undefined
												: check.data?.constraints.find(
														(checked, at) =>
															at === index && checked.name === constraint.name,
													)
										}
									/>
								</span>
								{missingNote(constraint.name) ?? (
									<ConstraintFigures
										result={resultOf(constraint.name)}
										onOpenCells={() => setOpened(resultOf(constraint.name))}
									/>
								)}
								{!readOnly && (
									<div className="flex">
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Edit ${constraint.name}`}
											onClick={() => setEditing(constraint)}
										>
											<PencilSimpleIcon />
										</Button>
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Delete ${constraint.name}`}
											onClick={() => setDeleting(constraint)}
										>
											<TrashIcon />
										</Button>
									</div>
								)}
							</div>
							<code className="whitespace-pre-wrap break-words font-mono text-xs">
								<ExpressionText text={constraint.expression} />
							</code>
							{constraint.description !== undefined &&
								constraint.description !== "" && (
									<span className="text-muted-foreground">
										{constraint.description}
									</span>
								)}
						</li>
					))}
					{globals.map((result) => (
						<li
							key={`global:${result.name}`}
							className="flex items-start gap-3 px-3 py-2 text-sm"
						>
							<div className="flex min-w-0 grow flex-col gap-1">
								<span className="flex items-center gap-2">
									<span className="font-medium">{result.name}</span>
									<Badge variant="outline">Global</Badge>
									{!result.is_applied && (
										<Badge variant="secondary">Not applied</Badge>
									)}
								</span>
								{!result.is_applied && result.detail !== null && (
									<span className="text-muted-foreground">{result.detail}</span>
								)}
							</div>
							<ConstraintFigures
								result={result.is_applied ? result : undefined}
								dualUnit={globalUnit}
							/>
						</li>
					))}
				</ul>
			)}
			<Sheet
				open={opened !== undefined}
				onOpenChange={(open) => !open && setOpened(undefined)}
			>
				<SheetContent className="gap-3 data-[side=right]:sm:max-w-xl">
					{opened !== undefined && results !== undefined && (
						<ConstraintCells
							fileName={`${network.name}-${opened.name}.csv`}
							constraint={opened}
							timesteps={results.snapshots}
						/>
					)}
				</SheetContent>
			</Sheet>
			<ConstraintDialog
				network={network}
				open={adding}
				onOpenChange={setAdding}
			/>
			<ConstraintDialog
				network={network}
				editing={editing}
				open={editing !== undefined}
				onOpenChange={(open) => {
					if (!open) {
						setEditing(undefined);
					}
				}}
			/>
			<DeleteListedDialog
				network={network}
				name={deleting?.name}
				noun="constraint"
				write={async (name) => {
					const remaining = constraints.filter((one) => one.name !== name);
					try {
						const written = await write.mutateAsync({
							project: network.project,
							name: network.name,
							data: {
								constraints: remaining,
								title: versionTitle("Delete", "constraint", name),
							},
						});
						await followVersion(
							network.project,
							network.name,
							network.version_id,
							written,
						);
					} catch (error) {
						const problem = readProblem(error);
						if (problem?.status === 422 || problem?.status === 409) {
							track("save_refused", {
								what: "constraints",
								reason: problemSlug(problem),
							});
						}
						throw error;
					}
					track("constraints_saved", { count: remaining.length });
				}}
				onClose={() => setDeleting(undefined)}
			/>
		</PageSection>
	);
}

function CheckState({ checked }: { checked: CheckedConstraint | undefined }) {
	if (checked === undefined) {
		return null;
	}
	const errors = errorsOf(checked.problems);
	const warnings = warningsOf(checked.problems);
	if (errors.length > 0) {
		return (
			<span
				className="text-destructive text-xs"
				title={errors.map(({ message }) => message).join("\n")}
			>
				{plural(errors.length, "error")}
			</span>
		);
	}
	if (warnings.length > 0) {
		return (
			<span
				className="text-warning text-xs"
				title={warnings.map(({ message }) => message).join("\n")}
			>
				{plural(warnings.length, "warning")}
			</span>
		);
	}
	return (
		<span className="text-success">
			<CheckIcon aria-hidden className="size-4" />
			<span className="sr-only">No problems</span>
		</span>
	);
}
