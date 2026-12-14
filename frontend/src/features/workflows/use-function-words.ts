import { useQuery } from "@tanstack/react-query";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import { getListWorkflowParameterTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { functionBlock } from "@/features/workflows/form";
import {
	describeSignature,
	findFlowingAt,
	parameterType,
	referenceType,
} from "@/features/workflows/scope";
import { stepListQueryOptions } from "@/features/workflows/steps";
import { useFunctionSignatures } from "@/features/workflows/use-function-signatures";
import { useTypeWords } from "@/features/workflows/use-type-words";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import { readReference } from "@/features/workflows/values";

export interface FunctionWords {
	// The first parameter, when a call gives it by position as its input.
	input: string | undefined;
	parameters: { name: string; type: string }[];
	result: string;
}

/**
 * How a function's signature reads: each parameter with the server's label for its type,
 * and the label of the type it gives, else the words for that type. A function the last
 * check did not type gives what its result reads in the form.
 */
export function useFunctionWords(): (fn: WorkflowFunction) => FunctionWords {
	const { form } = useWorkflowEditing();
	const signatures = useFunctionSignatures();
	const typeWords = useTypeWords();
	const steps = useQuery(stepListQueryOptions()).data?.items;
	const types = useQuery({
		...getListWorkflowParameterTypesQueryOptions(),
		staleTime: "static",
	}).data?.items;
	return (fn) => {
		const labelOf = (type: string) =>
			types?.find((held) => held.name === type)?.label ?? type;
		const described =
			form === null
				? undefined
				: describeSignature(form, fn.name, signatures)?.output;
		const output =
			form === null || described?.kind !== "unknown"
				? described
				: referenceType(
						readReference(fn.result),
						findFlowingAt(
							form,
							steps,
							{ block: functionBlock(fn.name), index: fn.steps.length },
							signatures,
						).scope,
						form.variables,
					);
		const outputType = types?.find(
			(held) =>
				output !== undefined &&
				!output.is_nullable &&
				parameterType({ name: held.name, type: held.name }).kind ===
					output.kind,
		);
		const [first, ...rest] = fn.parameters;
		const isInput =
			first !== undefined && parameterType(first).kind === "network";
		return {
			input: isInput ? first.name : undefined,
			parameters: (isInput ? rest : fn.parameters).map((parameter) => ({
				name: parameter.name,
				type: labelOf(parameter.type),
			})),
			result: outputType === undefined ? typeWords(output) : outputType.label,
		};
	};
}
