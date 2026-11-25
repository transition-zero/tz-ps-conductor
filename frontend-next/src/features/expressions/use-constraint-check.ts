import {
	keepPreviousData,
	queryOptions,
	useQuery,
} from "@tanstack/react-query";
import { syntaxRefusal } from "@tz-ps-conductor/sdk/expressions/syntax";
import type { Constraint, Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	checkNetworkConstraints,
	getCheckNetworkConstraintsMutationKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useMemo } from "react";
import type { ExpressionCheck } from "@/features/expressions/expression-editor";
import { nameInUse } from "@/features/forms/names";
import { useDebounced } from "@/hooks/use-debounced";

const CHECK_DELAY_MS = 400;

interface Written {
	name: string;
	expression: string;
}

function constraintCheckQueryOptions(
	network: Pick<Network, "project" | "name" | "version_id">,
	constraints: readonly Constraint[],
) {
	const { project, name, version_id } = network;
	return queryOptions({
		queryKey: [
			...getCheckNetworkConstraintsMutationKey(),
			project,
			name,
			version_id,
			constraints,
		],
		queryFn: ({ signal }) =>
			checkNetworkConstraints(
				project,
				name,
				{ constraints: [...constraints] },
				{ signal },
			),
		placeholderData: keepPreviousData,
	});
}

// The one being written goes at `at` under a name no other holds in any case, so a
// name still being typed cannot make the whole check a 422.
function checkedList(
	held: readonly Constraint[],
	at: number,
	written: Written,
): Constraint[] {
	const taken = held.filter((_, index) => index !== at).map(({ name }) => name);
	let name = written.name.trim() || "Draft";
	for (let suffix = 2; nameInUse(name, taken) !== undefined; suffix += 1) {
		name = `Draft ${suffix}`;
	}
	const list = held.slice();
	list[at] = { name, expression: written.expression };
	return list;
}

const refusalOf = (expression: string) =>
	expression.trim() === ""
		? undefined
		: syntaxRefusal(expression, "constraint");

/**
 * The check of the constraint at `at` of `constraints` (`constraints.length` for a new
 * one) as `name` and `expression`, against the network's saved version. A syntax error
 * is reported at once; the server is asked once the text has held still.
 */
export function useConstraintCheck({
	network,
	constraints,
	at,
	name,
	expression,
}: {
	network: Pick<Network, "project" | "name" | "version_id">;
	constraints: readonly Constraint[];
	at: number;
	name: string;
	expression: string;
}): ExpressionCheck {
	const written = useMemo(() => ({ name, expression }), [name, expression]);
	const settled = useDebounced(written, CHECK_DELAY_MS);
	const sent = useMemo(
		() => checkedList(constraints, at, settled),
		[constraints, at, settled],
	);
	const sendable =
		settled.expression.trim() !== "" &&
		refusalOf(settled.expression) === undefined;
	const check = useQuery({
		...constraintCheckQueryOptions(network, sent),
		enabled: sendable,
	});
	const refusal = useMemo(() => refusalOf(expression), [expression]);
	const answered =
		settled.expression === expression &&
		check.isSuccess &&
		!check.isPlaceholderData
			? check.data.constraints[at]?.problems
			: undefined;
	return useMemo(
		() => ({
			problems:
				refusal === undefined
					? answered
					: [{ severity: "error" as const, ...refusal }],
		}),
		[refusal, answered],
	);
}
