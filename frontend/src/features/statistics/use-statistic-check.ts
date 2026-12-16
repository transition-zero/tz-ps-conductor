import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type {
	DerivedValue,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	checkNetworkDerivedValues,
	getGetNetworkQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useMemo } from "react";
import type { ExpressionCheck } from "@/features/expressions/expression-editor";
import { CHECK_PAUSE_MS } from "@/features/expressions/utils";
import { nameInUse } from "@/features/forms/names";
import { useDebounced } from "@/hooks/use-debounced";
import { problemOf } from "@/lib/errors";

// The check refuses a list holding one name twice in any case, and reads no name, so
// the statistic being written goes under one no other holds.
function unheldName(held: readonly DerivedValue[]) {
	const names = held.map(({ name }) => name);
	let name = "Draft";
	for (let suffix = 2; nameInUse(name, names) !== undefined; suffix += 1)
		name = `Draft ${suffix}`;
	return name;
}

/**
 * The check of the list a save would send, `held` then `expression`, once typing pauses.
 * A save refuses the whole list when any statistic holds an error, so `others` names
 * each held statistic that does, from the last answer while the next is asked.
 */
export function useStatisticCheck(
	network: Pick<Network, "project" | "name" | "version_id">,
	held: readonly DerivedValue[],
	expression: string,
): {
	check: ExpressionCheck;
	others: { name: string; message: string }[];
	canSave: boolean;
	// The answer refuses the text or a held statistic.
	refused: boolean;
	answeredAt: number;
	failed: boolean;
	retry: () => void;
} {
	const { project, name, version_id: version = null } = network;
	const checking = useDebounced(expression, CHECK_PAUSE_MS);
	const sent = useMemo(
		() => [...held, { name: unheldName(held), expression: checking }],
		[held, checking],
	);
	const query = useQuery({
		queryKey: [
			`${getGetNetworkQueryKey(project, name)[0]}/derived-values:check`,
			version,
			sent,
		],
		queryFn: ({ signal }) =>
			checkNetworkDerivedValues(
				project,
				name,
				{ derived_values: sent },
				{ signal },
			),
		enabled: checking.trim() !== "",
		// The key names no version on a warehouse that keeps none, so an answer is kept only
		// while a panel uses it, and Reload's invalidation asks again.
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 0,
		placeholderData: keepPreviousData,
	});
	const current =
		checking === expression &&
		query.isSuccess &&
		!query.isPlaceholderData &&
		!query.isFetching;
	const problems = current
		? query.data.derived_values.at(-1)?.problems
		: undefined;
	const others = (query.data?.derived_values.slice(0, -1) ?? []).flatMap(
		({ name: owner, problems: found }) =>
			found
				.filter(({ severity }) => severity === "error")
				.map(({ message }) => ({ name: owner, message })),
	);
	const failed = query.isError && checking === expression;
	return {
		check: {
			problems,
			...(failed && { failure: { detail: problemOf(query.error)?.detail } }),
		},
		others,
		canSave:
			problems !== undefined &&
			!problems.some(({ severity }) => severity === "error") &&
			others.length === 0,
		refused:
			(problems?.some(({ severity }) => severity === "error") ?? false) ||
			(current && others.length > 0),
		answeredAt: query.dataUpdatedAt,
		failed,
		retry: () => void query.refetch(),
	};
}
