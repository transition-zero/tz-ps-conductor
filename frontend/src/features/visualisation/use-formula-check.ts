import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	checkNetworkDerivedValues,
	getGetNetworkQueryKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import type { ExpressionCheck } from "@/features/expressions/expression-editor";
import { CHECK_PAUSE_MS } from "@/features/expressions/utils";
import { problemOf } from "@/lib/errors";

/**
 * The server's check of a chart formula once typing pauses, with `refusal`'s reason, such
 * as reading results on an unsolved version, as one more error.
 */
export function useFormulaCheck(
	network: Pick<Network, "project" | "name" | "version_id">,
	expression: string,
	refusal: (expression: string) => string | undefined,
): {
	check: ExpressionCheck;
	canApply: boolean;
	unit: string | null | undefined;
} {
	const { project, name, version_id: version = null } = network;
	const [checking, setChecking] = useState(expression);
	useEffect(() => {
		const pause = setTimeout(() => setChecking(expression), CHECK_PAUSE_MS);
		return () => clearTimeout(pause);
	}, [expression]);
	const query = useQuery({
		queryKey: [
			// Under the network's own key, so `removePath` on the network reaches it.
			`${getGetNetworkQueryKey(project, name)[0]}/derived-values:check`,
			version,
			checking,
		],
		queryFn: ({ signal }) =>
			checkNetworkDerivedValues(
				project,
				name,
				// The check needs a name; this one is never shown or saved.
				{ derived_values: [{ name: "formula", expression: checking }] },
				{ signal },
			),
		enabled: checking.trim() !== "",
		staleTime: "static",
	});
	const current = checking === expression && query.isSuccess;
	const refused = current ? refusal(expression) : undefined;
	const problems = current
		? [
				...(query.data.derived_values[0]?.problems ?? []),
				...(refused === undefined
					? []
					: [
							{
								severity: "error" as const,
								message: refused,
								position: null,
								end: null,
							},
						]),
			]
		: undefined;
	const failed = query.isError && checking === expression;
	return {
		check: {
			problems,
			...(failed && { failure: { detail: problemOf(query.error)?.detail } }),
		},
		canApply:
			problems !== undefined &&
			!problems.some(({ severity }) => severity === "error"),
		// Undefined until the check of what is typed lands; null where none is worked out.
		unit: current ? (query.data.derived_values[0]?.unit ?? null) : undefined,
	};
}
