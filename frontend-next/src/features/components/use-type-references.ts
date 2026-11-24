import { useQuery } from "@tanstack/react-query";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo } from "react";
import {
	componentTypeQueryOptions,
	incomingFields,
} from "@/features/components/utils";

// The framework's types and one type's description, with what names a component of
// that type: `tokens` maps component_type to url token, and `incoming` lists the
// fields of other types that refer to it, empty until the types are read.
export function useTypeReferences(framework: string, type: string) {
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const description = useQuery({
		...componentTypeQueryOptions(framework, type),
		enabled: framework !== "",
	});
	const typeItems = types.data?.items;
	const componentType =
		typeItems?.find((each) => each.url_token === type)?.component_type ?? "";
	const tokens = useMemo(
		() =>
			new Map(
				(typeItems ?? []).map((each) => [each.component_type, each.url_token]),
			),
		[typeItems],
	);
	const referencedBy = description.data?.referenced_by;
	const incoming = useMemo(
		() =>
			typeItems === undefined ? [] : incomingFields(referencedBy ?? [], tokens),
		[typeItems, tokens, referencedBy],
	);
	return { typeItems, componentType, description, tokens, incoming };
}
