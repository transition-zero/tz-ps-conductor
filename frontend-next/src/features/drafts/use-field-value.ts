import { useQueries, useQuery } from "@tanstack/react-query";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	componentTypeQueryOptions,
	unboundedAsGlyph,
} from "@/features/components/utils";
import { useShownValue } from "@/features/drafts/use-shown-value";

/**
 * A value as the grid shows it, which reads each of `types`' fields so that a number
 * field's unbounded value reads ∞ and a text field's "Infinity" stays as typed.
 */
export function useFieldValue(
	project: string,
	name: string,
	types: readonly string[],
): (type: string, attribute: string, value: unknown) => string {
	const shown = useShownValue();
	const framework = useQuery(getGetNetworkQueryOptions(project, name)).data
		?.framework;
	const described = useQueries({
		queries: types.map((type) => ({
			...componentTypeQueryOptions(framework ?? "", type),
			enabled: framework !== undefined,
		})),
	});
	return (type, attribute, value) => {
		const field = described[types.indexOf(type)]?.data?.fields.find(
			(each) => each.name === attribute,
		);
		const text = shown(value);
		return field === undefined ? text : unboundedAsGlyph(field, text);
	};
}
