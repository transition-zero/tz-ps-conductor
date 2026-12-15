import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";

export function useTypeWords(): (
	type: WorkflowStepValueType | undefined,
) => string {
	const { t } = useLingui();
	return (type) => {
		switch (type?.kind) {
			case "network":
			case "network_ref":
				return t`a network`;
			case "number":
			case "integer":
				return type.is_nullable ? t`a number or none` : t`a number`;
			case "boolean":
				return t`yes or no`;
			case "string":
				return t`text`;
			case "list":
			case "tuple":
				return t`a list`;
			case "enum":
				return t`a choice`;
			default:
				return t`a value`;
		}
	};
}
