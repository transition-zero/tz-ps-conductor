import { useLingui } from "@lingui/react/macro";
import { attributeNameFault } from "@/features/workflows/utils";

/** The message for a name a change's attribute may not take, or none when it may. */
export function useAttributeProblem(): (name: string) => string | undefined {
	const { t } = useLingui();
	return (name) => {
		switch (attributeNameFault(name)) {
			case "reserved":
				return t`${name} is reserved for the step's id.`;
			case "keyword":
				return t`${name} is a Python keyword.`;
			case "identifier":
				return t`Use letters, digits and underscores, starting with a letter or underscore.`;
			case "unassignable":
				return t`Python cannot assign ${name}.`;
			case "normalised": {
				const read = name.normalize("NFKC");
				return t`Python reads ${name} as ${read}.`;
			}
			default:
				return undefined;
		}
	};
}
