import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { WorkflowStepParameter } from "@tz-ps-conductor/sdk/generated/model/workflowStepParameter";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { ReactNode } from "react";
import { HIDDEN_LABELS } from "@/features/workflows/constants";
import { setArgument } from "@/features/workflows/form";
import type { ColumnStep } from "@/features/workflows/layout";
import { findScope, type Scope } from "@/features/workflows/scope";
import {
	findInputParameter,
	readInputValue,
	stepListQueryOptions,
} from "@/features/workflows/steps";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	type ChangeOperation,
	formatValue,
	readChange,
	readReference,
} from "@/features/workflows/values";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";
import { WorkflowValueControl } from "@/features/workflows/workflow-value-control";

const SAVE_TARGETS = new Set(["as_new_version_of", "as_new_network"]);

const words = (name: string) => name.replaceAll("_", " ");

const capitalised = (name: string) => {
	const spaced = words(name);
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

function Glue({ children }: { children: ReactNode }) {
	return <span className="text-xs text-foreground-faint">{children}</span>;
}

/** A step's values as a sentence: what it reads, then each value worth showing on the rail. */
export function WorkflowStepSentence({ item }: { item: ColumnStep }) {
	const { t } = useLingui();
	const { node, step } = item;
	const { form, edit } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const scope: Scope = (form && findScope(form, steps, node.id)) ?? {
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
		step.name === "workflow.save"
			? step.parameters.filter((parameter) => SAVE_TARGETS.has(parameter.name))
			: [];
	const isOneOf = oneOf.length > 1;
	const operationWords: Record<ChangeOperation, string> = {
		$set: t`set`,
		$add: t`add`,
		$scale: t`scale`,
	};
	const parts: ReactNode[] = [];
	const shown = (
		parameter: WorkflowStepParameter,
		value: WorkflowValue | undefined,
		label: ReactNode,
		isInput = false,
	) => (
		<span key={parameter.name} className="inline-flex items-center gap-1.5">
			{label}
			<WorkflowValueControl
				type={parameter.type}
				value={value}
				placeholder={
					parameter.default == null ? undefined : formatValue(parameter.default)
				}
				tone={parameter.type.kind === "expression" ? "code" : "plain"}
				scope={scope}
				label={capitalised(parameter.name)}
				pinsNetwork
				onChange={(next, alsoChange) =>
					edit(
						(current) =>
							setArgument(
								alsoChange === undefined ? current : alsoChange(current),
								node.id,
								parameter.name,
								next,
								isInput,
							),
						`${node.id}:${parameter.name}`,
					)
				}
			/>
		</span>
	);

	for (const [index, parameter] of step.parameters.entries()) {
		if (isOneOf && oneOf.includes(parameter)) {
			if (parameter !== oneOf[0]) continue;
			const given =
				oneOf.find((held) => keywords[held.name] != null) ?? parameter;
			parts.push(
				shown(
					given,
					keywords[given.name] ?? undefined,
					<Glue>{words(given.name)}</Glue>,
				),
			);
			continue;
		}
		if (parameter.type.kind === "attribute_changes") {
			for (const [name, value] of Object.entries(keywords)) {
				if (declared.has(name)) continue;
				const change = readChange(value) ?? {
					operation: "$set" as const,
					operand: value,
				};
				const operation = (
					<WorkflowValueChip value={operationWords[change.operation]} />
				);
				const attribute = <WorkflowValueChip value={name} tone="code" />;
				const operand = <WorkflowValueChip value={change.operand} />;
				parts.push(
					<span
						key={`change:${name}`}
						className="inline-flex items-center gap-1.5"
					>
						{operation}
						{change.operation === "$add" ? (
							<>
								{operand}
								<Glue>{t`to`}</Glue>
								{attribute}
							</>
						) : change.operation === "$scale" ? (
							<>
								{attribute}
								<Glue>{t`by`}</Glue>
								{operand}
							</>
						) : (
							<>
								{attribute}
								<Glue>{t`to`}</Glue>
								{operand}
							</>
						)}
					</span>,
				);
			}
			continue;
		}
		const isInput = index === 0 && input !== undefined;
		const value = isInput
			? readInputValue(node, parameter)
			: keywords[parameter.name];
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
