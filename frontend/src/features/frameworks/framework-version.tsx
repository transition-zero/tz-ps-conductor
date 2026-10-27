import { useQuery } from "@tanstack/react-query";
import { getGetFrameworkQueryOptions } from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";

export function FrameworkVersion({ framework }: { framework: string }) {
	const { data } = useQuery(getGetFrameworkQueryOptions(framework));
	return data?.version == null ? null : (
		<Badge variant="outline">{data.version}</Badge>
	);
}
