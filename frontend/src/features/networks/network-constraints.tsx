import {
	CheckIcon,
	PencilSimpleIcon,
	PlusIcon,
	TrashIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { problemSlug, readProblem } from "#/features/forms/problem";
import { track } from "#/features/product-tips/track";
import { ifMatch } from "#/features/series/series-write";
import { plural } from "#/lib/format-number";
import type { CheckedConstraint } from "#/sdk/generated/model/checkedConstraint";
import type { Constraint } from "#/sdk/generated/model/constraint";
import type { Network } from "#/sdk/generated/model/network";
import { useWriteNetworkConstraints } from "#/sdk/generated/networks/networks";
import { getGetFrameworkQueryOptions } from "#/sdk/generated/registry/registry";
import { Button } from "#/ui/components/button";
import { PageSection } from "#/ui/components/page-header";
import {
	constraintCheckQueryOptions,
	errorsOf,
	warningsOf,
} from "./constraint-check";
import { DeleteListedDialog } from "./delete-listed-dialog";
import { ConstraintDialog } from "./edit-constraint-dialog";

export function NetworkConstraints({ network }: { network: Network }) {
	const constraints = network.constraints ?? [];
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
		enabled: supported && constraints.length > 0,
	});

	if (!supported) {
		return null;
	}

	return (
		<PageSection
			title="Constraints"
			actions={
				<Button variant="outline" size="sm" onClick={() => setAdding(true)}>
					<PlusIcon data-icon="inline-start" />
					Add constraint
				</Button>
			}
		>
			{constraints.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					No constraints. A constraint is a linear expression a solve holds,
					such as a cap on gas output.
				</p>
			) : (
				<ul aria-label="Constraints" className="divide-y rounded-lg border">
					{constraints.map((constraint, index) => (
						<li
							key={constraint.name}
							className="flex items-start gap-3 px-3 py-2 text-sm"
						>
							<div className="flex min-w-0 grow flex-col gap-1">
								<span className="flex items-center gap-2">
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
								<code className="whitespace-pre-wrap break-words font-mono text-xs">
									{constraint.expression}
								</code>
								{constraint.description !== undefined &&
									constraint.description !== "" && (
										<span className="text-muted-foreground">
											{constraint.description}
										</span>
									)}
							</div>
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
						</li>
					))}
				</ul>
			)}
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
						await write.mutateAsync({
							project: network.project,
							name: network.name,
							data: { constraints: remaining },
						});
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
