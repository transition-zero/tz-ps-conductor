import { useLingui } from "@lingui/react/macro";
import type { WorkflowFunction } from "@tz-ps-conductor/sdk/generated/model/workflowFunction";
import { useFunctionWords } from "@/features/workflows/use-function-words";

/** What a call says it calls: the signature, with the server's type labels. */
export function useCallSignatureWords(): (
	fn: WorkflowFunction | undefined,
) => string {
	const { t } = useLingui();
	const functionWords = useFunctionWords();
	return (fn) => {
		if (fn === undefined)
			return t`calls a function this workflow does not have`;
		const { input, parameters: listed, result } = functionWords(fn);
		const parameters = [
			...(input === undefined ? [] : [input]),
			...listed.map((parameter) => `${parameter.name}: ${parameter.type}`),
		].join(", ");
		const name = fn.name;
		return t`calls ${name}(${parameters}) → ${result}`;
	};
}
