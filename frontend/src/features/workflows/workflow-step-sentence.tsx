import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { type ReactNode, useState } from "react";
import { HIDDEN_LABELS } from "@/features/workflows/constants";
import {
	findPlace,
	SAVE_STEP,
	SAVE_TARGETS,
	setArgument,
} from "@/features/workflows/form";
import { findNetworkParameter } from "@/features/workflows/functions";
import type { ColumnStep } from "@/features/workflows/layout";
import {
	findFlowingAt,
	findScope,
	isFitting,
	type Scope,
} from "@/features/workflows/scope";
import {
	findInputParameter,
	readInputValue,
	readKeyword,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useNamedArguments } from "@/features/workflows/use-named-arguments";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { formatValue, readReference } from "@/features/workflows/values";
import { WorkflowChanges } from "@/features/workflows/workflow-changes";
import { WorkflowMismatchChip } from "@/features/workflows/workflow-mismatch-chip";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/ui/select";

const words = (name: string) => name.replaceAll("_", " ");

const capitalised = (name: string) => {
	const spaced = words(name);
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

function Glue({ children }: { children: ReactNode }) {
	return <span className="text-xs text-foreground-faint">{children}</span>;
}

/** A step's values as a sentence: what it reads, then each value worth showing on the rail. */
export function WorkflowStepSentence({
	item,
	problemsId,
}: {
	item: ColumnStep;
	// The id of the step's problem list, whose `n`th line is `<problemsId>-<n>`.
	problemsId: string;
}) {
	const { t } = useLingui();
	const { node, step } = item;
	const { form, edit, isReadOnly } = useWorkflowEditing();
	const named = useNamedArguments(node);
	const problems = useStepProblems(node.id);
	const [pickedTarget, setPickedTarget] = useState<string>();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const signatures = useFunctionSignatures();
	const scope: Scope = (form &&
		findScope(form, steps, node.id, signatures)) ?? {
		outputs: [],
	};
	const keywords = node.keywords ?? {};
	const raw = (name: string, value: WorkflowValue) => (
		<span key={`raw:${name}`} className="inline-flex items-center gap-1.5">
			<Glue>{name}</Glue>
			<WorkflowValueChip value={value} />
		</span>
	);
	if (step === undefined)
		return (
			<>
				{node.input !== undefined && <WorkflowValueChip value={node.input} />}
				{Object.entries(keywords).map(([name, value]) => raw(name, value))}
			</>
		);
	const input = findInputParameter(step);
	const declared = new Set(step.parameters.map((parameter) => parameter.name));
	const takesChanges = step.parameters.some(
		(parameter) => parameter.type.kind === "attribute_changes",
	);
	// Save names one of its two targets; any other step's arguments stand alone.
	const oneOf =
		step.name === SAVE_STEP
			? step.parameters.filter((parameter) =>
					SAVE_TARGETS.includes(parameter.name),
				)
			: [];
	const isOneOf = oneOf.length > 1;
	const parts: ReactNode[] = [];
	const place = form === null ? undefined : findPlace(form, node.id);
	// A function's first step reads the function's network by position.
	const functionNetwork =
		form === null ||
		place?.block.function === undefined ||
		place.block.owner !== null ||
		place.index !== 0
			? undefined
			: findNetworkParameter(form, place.block.function);
	const flowing =
		form === null || place === undefined || steps === undefined
			? undefined
			: findFlowingAt(form, steps, place, signatures).type;
	if (
		input !== undefined &&
		flowing !== undefined &&
		readInputValue(node, input) === undefined &&
		!isFitting(flowing, input.type)
	)
		parts.push(
			<WorkflowMismatchChip
				key="mismatch"
				node={node}
				step={step}
				flowing={flowing}
			/>,
		);
	const problemOf = (names: readonly string[]) =>
		problems.find(
			(problem) =>
				problem.parameter !== undefined && names.includes(problem.parameter),
		);
	const shown = (
		parameter: WorkflowStepParameter,
		value: WorkflowValue | undefined,
		label: ReactNode,
		isInput = false,
		key = parameter.name,
	) => {
		const problem = problemOf(
			oneOf.includes(parameter) ? SAVE_TARGETS : [parameter.name],
		);
		return (
			<span key={key} className="inline-flex items-center gap-1.5">
				{label}
				<WorkflowValueControl
					key={parameter.name}
					type={parameter.type}
					value={value}
					placeholder={
						parameter.default == null
							? undefined
							: formatValue(
									parameter.default,
									parameter.type.kind === "expression" &&
										typeof parameter.default !== "string",
								)
					}
					tone={parameter.type.kind === "expression" ? "code" : "plain"}
					scope={scope}
					label={capitalised(parameter.name)}
					problem={problem}
					describedBy={
						problem === undefined
							? undefined
							: `${problemsId}-${problems.indexOf(problem)}`
					}
					pinsNetwork
					isNewNetwork={
						step.name === SAVE_STEP && parameter.name === "as_new_network"
					}
					onChange={(next, alsoChange) =>
						edit(
							(current) =>
								setArgument(
									alsoChange === undefined ? current : alsoChange(current),
									node.id,
									parameter.name,
									next,
									isInput && !named.has(parameter.name),
								),
							`${node.id}:${parameter.name}`,
						)
					}
				/>
			</span>
		);
	};

	for (const [index, parameter] of step.parameters.entries()) {
		if (isOneOf && oneOf.includes(parameter)) {
			if (parameter !== oneOf[0]) continue;
			const given =
				oneOf.find((held) => readKeyword(node, held.name) != null) ??
				oneOf.find((held) => held.name === pickedTarget) ??
				parameter;
			parts.push(
				shown(
					given,
					readKeyword(node, given.name) ?? undefined,
					isReadOnly ? (
						<Glue>{words(given.name)}</Glue>
					) : (
						<Select
							value={given.name}
							onValueChange={(next) => {
								if (next === null || next === given.name) return;
								setPickedTarget(next);
								edit((current) =>
									oneOf.reduce(
										(form, held) =>
											setArgument(form, node.id, held.name, undefined, false),
										current,
									),
								);
							}}
						>
							<SelectTrigger
								aria-label={t`Save as`}
								className="data-[size=default]:h-auto gap-1 border-transparent bg-transparent px-0 text-xs text-foreground-faint"
							>
								{words(given.name)}
							</SelectTrigger>
							<SelectContent alignItemWithTrigger={false} align="start">
								{oneOf.map((held) => (
									<SelectItem key={held.name} value={held.name}>
										{words(held.name)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					),
					false,
					"save-target",
				),
			);
			continue;
		}
		if (parameter.type.kind === "attribute_changes") {
			parts.push(
				<WorkflowChanges
					key="changes"
					node={node}
					declared={declared}
					scope={scope}
					problemsId={problemsId}
				/>,
			);
			continue;
		}
		const isInput = index === 0 && input !== undefined;
		const read = isInput
			? readInputValue(node, parameter)
			: readKeyword(node, parameter.name);
		const value =
			read === undefined && isInput && parameter.type.kind === "network"
				? functionNetwork === undefined
					? undefined
					: { $param: functionNetwork }
				: read;
		const isShown = isInput
			? value !== undefined || parameter.type.kind !== "network"
			: value !== undefined ||
				parameter.is_required ||
				parameter.type.kind === "enum" ||
				parameter.type.kind === "boolean" ||
				parameter.type.kind === "network_ref";
		if (!isShown) continue;
		const label = isInput
			? value !== undefined &&
				readReference(value)?.kind === "output" && <Glue>{t`from`}</Glue>
			: !HIDDEN_LABELS.has(parameter.name) && (
					<Glue>{words(parameter.name)}</Glue>
				);
		parts.push(shown(parameter, value, label, isInput));
	}
	if (!takesChanges)
		for (const [name, value] of Object.entries(keywords))
			if (!declared.has(name)) parts.push(raw(name, value));
	return <>{parts}</>;
}
