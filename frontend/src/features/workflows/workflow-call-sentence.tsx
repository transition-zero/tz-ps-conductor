import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import type { ReactNode } from "react";
import { readCallInput } from "@/features/workflows/form";
import { setCallArgument, setCallInput } from "@/features/workflows/functions";
import type { ColumnCall } from "@/features/workflows/layout";
import {
	describeSignature,
	findScope,
	type Scope,
} from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useStepProblems } from "@/features/workflows/use-step-problems";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { formatValue } from "@/features/workflows/values";
import { WorkflowValueChip } from "@/features/workflows/workflow-value-chip";
import {
	type WorkflowValueChange,
	WorkflowValueControl,
} from "@/features/workflows/workflow-value-control";

const words = (name: string) => name.replaceAll("_", " ");

const capitalised = (name: string) => {
	const spaced = words(name);
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

function Glue({ children }: { children: ReactNode }) {
	return <span className="text-xs text-foreground-faint">{children}</span>;
}

/**
 * A call's values as a sentence: what its first network reads when it is given, then
 * each other parameter in its signature's order, each edited as a step's chip is.
 */
export function WorkflowCallSentence({
	item,
	problemsId,
}: {
	item: ColumnCall;
	// The id of the call's problem list, whose `n`th line is `<problemsId>-<n>`.
	problemsId: string;
}) {
	const { node } = item;
	const { form, edit } = useWorkflowEditing();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const signatures = useFunctionSignatures();
	const problems = useStepProblems(node.id);
	const scope: Scope = (form &&
		findScope(form, steps, node.id, signatures)) ?? {
		outputs: [],
	};
	const signature =
		form === null
			? undefined
			: describeSignature(form, node.function, signatures);
	const given = node.arguments ?? {};
	const read = form === null ? node.input : readCallInput(form, node);
	const raw = (name: string, value: WorkflowValue) => (
		<span key={`raw:${name}`} className="inline-flex items-center gap-1.5">
			<Glue>{words(name)}</Glue>
			<WorkflowValueChip value={value} />
		</span>
	);
	if (signature === undefined)
		return (
			<>
				{node.input !== undefined && <WorkflowValueChip value={node.input} />}
				{Object.entries(given).map(([name, value]) => raw(name, value))}
			</>
		);
	const [first, ...rest] = signature.parameters;
	const input =
		first !== undefined &&
		!first.is_keyword_only &&
		first.type.kind === "network"
			? first
			: undefined;
	const others = input === undefined ? signature.parameters : rest;
	const control = (
		key: string,
		name: string,
		type: WorkflowStepValueType,
		value: WorkflowValue | undefined,
		placeholder: string | undefined,
		change: (
			value: WorkflowValue | undefined,
		) => (form: WorkflowForm) => WorkflowForm,
	) => {
		const problem = problems.find((held) => held.parameter === name);
		const onChange: WorkflowValueChange = (next, alsoChange) =>
			edit(
				(current) =>
					change(next)(
						alsoChange === undefined ? current : alsoChange(current),
					),
				`${node.id}:${name}`,
			);
		return (
			<WorkflowValueControl
				key={key}
				type={type}
				value={value}
				placeholder={placeholder}
				scope={scope}
				label={capitalised(name)}
				problem={problem}
				describedBy={
					problem === undefined
						? undefined
						: `${problemsId}-${problems.indexOf(problem)}`
				}
				onChange={onChange}
			/>
		);
	};
	const parts: ReactNode[] = [];
	if (input !== undefined && read !== undefined)
		parts.push(
			control(
				"input",
				input.name,
				input.type,
				read,
				undefined,
				(next) => (current) => setCallInput(current, node.id, next),
			),
		);
	const declared = new Set(signature.parameters.map((held) => held.name));
	for (const parameter of others) {
		const value = given[parameter.name];
		const isShown =
			value !== undefined ||
			parameter.is_required ||
			parameter.type.kind === "enum" ||
			parameter.type.kind === "boolean";
		if (!isShown) continue;
		parts.push(
			<span key={parameter.name} className="inline-flex items-center gap-1.5">
				<Glue>{words(parameter.name)}</Glue>
				{control(
					parameter.name,
					parameter.name,
					parameter.type,
					value,
					parameter.default == null
						? undefined
						: formatValue(parameter.default),
					(next) => (current) =>
						setCallArgument(current, node.id, parameter.name, next),
				)}
			</span>,
		);
	}
	for (const [name, value] of Object.entries(given))
		if (!declared.has(name)) parts.push(raw(name, value));
	if (input === undefined && node.input !== undefined)
		parts.unshift(<WorkflowValueChip key="input" value={node.input} />);
	return <>{parts}</>;
}
