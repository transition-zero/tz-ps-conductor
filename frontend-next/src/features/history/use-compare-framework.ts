import { useQueries } from "@tanstack/react-query";
import type {
	ComponentTypeSummary,
	NetworkVersionComparison,
} from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { isApiNotFound } from "@/lib/errors";

export function useCompareFramework(
	project: string,
	name: string,
	comparison: NetworkVersionComparison | undefined,
) {
	const tokens = Object.keys(comparison?.components ?? {});
	const { added = [], removed = [], changed = [] } = comparison?.series ?? {};
	const listed = [
		...new Set([
			...tokens,
			...[...added, ...removed, ...changed].map(({ type }) => type),
		]),
	];
	const enabled = listed.length > 0;
	const ids =
		comparison === undefined
			? []
			: [comparison.to.version_id, comparison.from.version_id];
	const versions = useQueries({
		queries: ids.map((version) => ({
			...getGetNetworkQueryOptions(project, name, { version }),
			enabled,
		})),
	});
	const frameworks = [
		...new Set(versions.flatMap(({ data }) => (data ? [data.framework] : []))),
	];
	const lists = useQueries({
		queries: frameworks.map((framework) => ({
			...getListFrameworkComponentTypesQueryOptions(framework),
			enabled,
		})),
	});
	const declared = new Map<
		string,
		{ framework: string; summary: ComponentTypeSummary }
	>();
	for (const token of listed) {
		for (const [index, framework] of frameworks.entries()) {
			const summary = lists[index]?.data?.items.find(
				(type) => type.url_token === token,
			);
			if (summary !== undefined) {
				declared.set(token, { framework, summary });
				break;
			}
		}
	}
	const described = [...declared.entries()].filter(([token]) =>
		tokens.includes(token),
	);
	const descriptions = useQueries({
		queries: described.map(([token, { framework }]) => ({
			...getGetFrameworkComponentTypeQueryOptions(framework, token),
			enabled,
		})),
	});
	const reads =
		tokens.length > 0 ? [...versions, ...lists, ...descriptions] : [];
	const failed = reads.filter(
		(read) =>
			read.isError && read.data === undefined && !isApiNotFound(read.error),
	);
	return {
		declared: [...declared.values()].map(({ summary }) => summary),
		fieldsOf: (token: string) =>
			descriptions[described.findIndex(([each]) => each === token)]?.data
				?.fields,
		pending: reads.some((read) => read.isLoading),
		error: failed[0]?.error ?? null,
		retry: () => {
			for (const read of failed) void read.refetch();
		},
	};
}
