import { useQuery } from "@tanstack/react-query";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { componentTypeQueryOptions } from "@/features/components/utils";

/**
 * The attributes a change may set on a component type: its input fields. Undefined
 * while unknown, as with no framework or a read that failed.
 */
export function useComponentAttributes(
	framework: string | undefined,
	componentType: string | undefined,
): string[] | undefined {
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework ?? ""),
		enabled: framework !== undefined,
	}).data?.items;
	const token = types?.find(
		(type) => type.component_type === componentType,
	)?.url_token;
	const fields = useQuery({
		...componentTypeQueryOptions(framework ?? "", token ?? ""),
		enabled: framework !== undefined && token !== undefined,
	}).data?.fields;
	return fields
		?.filter((field) => field.kind === "input" && !field.is_output)
		.map((field) => field.name);
}
