import { useQuery } from "@tanstack/react-query";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useMemo } from "react";
import {
	componentTypeQueryOptions,
	incomingFields,
	typeTokens,
} from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import { customConstraintsType } from "@/features/constraints/constraint-fields";

/**
 * The framework's types and one type's description, with what names a component of
 * that type: `tokens` maps component_type to url token, and `incoming` lists the fields
 * of other types that refer to it, empty until the types are read. Custom constraints
 * are described here, never read: the server knows no such type.
 */
export function useTypeReferences(framework: string, type: string) {
	const constraints = type === CUSTOM_CONSTRAINTS;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const read = useQuery({
		...componentTypeQueryOptions(framework, type),
		enabled: framework !== "" && !constraints,
	});
	const described = useMemo(
		() => (constraints ? customConstraintsType() : undefined),
		[constraints],
	);
	const description =
		described === undefined
			? {
					data: read.data,
					error: read.error,
					isError: read.isError,
					refetch: read.refetch,
				}
			: { data: described, error: null, isError: false, refetch: read.refetch };
	const typeItems = types.data?.items;
	const componentType =
		typeItems?.find((each) => each.url_token === type)?.component_type ?? "";
	const tokens = useMemo(() => typeTokens(typeItems ?? []), [typeItems]);
	const referencedBy = description.data?.referenced_by;
	const incoming = useMemo(
		() =>
			typeItems === undefined ? [] : incomingFields(referencedBy ?? [], tokens),
		[typeItems, tokens, referencedBy],
	);
	return { types, typeItems, componentType, description, tokens, incoming };
}
