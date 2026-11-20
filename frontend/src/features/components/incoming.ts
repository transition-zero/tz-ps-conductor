import type { QueryClient } from "@tanstack/react-query";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import { componentTypeQueryOptions } from "#/features/components/component-type";
import type { IncomingField } from "./draft/draft";

// `tokens` maps a type name to its url token.
export function incomingFields(
	description: ComponentTypeDescription,
	tokens: ReadonlyMap<string, string>,
): IncomingField[] {
	return description.referenced_by.flatMap((reference) => {
		const holder = tokens.get(reference.component_type);
		return holder === undefined
			? []
			: [
					{
						type: holder,
						field: reference.field,
						pattern: reference.pattern,
					},
				];
	});
}

export async function readIncomingFields(
	queryClient: QueryClient,
	framework: string,
	type: string,
	tokens: ReadonlyMap<string, string>,
): Promise<IncomingField[]> {
	return incomingFields(
		await queryClient.fetchQuery(componentTypeQueryOptions(framework, type)),
		tokens,
	);
}
