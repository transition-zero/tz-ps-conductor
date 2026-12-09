import { useLingui } from "@lingui/react/macro";
import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";

/** What a value type reads as in a sentence: "a network", "a solve result". */
export function useKindWords() {
	const { t } = useLingui();
	return (type: WorkflowStepValueType | undefined): string => {
		switch (type?.kind) {
			case "network":
				return t`a network`;
			case "network_ref":
				return t`a saved network`;
			case "number":
			case "integer":
				return t`a number`;
			case "boolean":
				return t`yes or no`;
			case "model":
				return type.fields?.some((field) => field.name === "network")
					? t`a solve result`
					: t`a record`;
			case "list":
			case "tuple":
				return t`a list`;
			default:
				return type === undefined ? t`nothing` : type.kind;
		}
	};
}
