import {
	keepPreviousData,
	queryOptions,
	useQuery,
} from "@tanstack/react-query";
import { syntaxRefusal } from "@tz-ps-conductor/sdk/expressions/syntax";
import type {
	ComponentDraft,
	Constraint,
	ConstraintCheckProblem,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	checkNetworkConstraints,
	getCheckNetworkConstraintsMutationKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useMemo } from "react";
import type { ExpressionCheck } from "@/features/expressions/expression-editor";
import { useLocalCheck } from "@/features/expressions/use-local-check";
import { nameInUse } from "@/features/forms/names";
import { useDebounced } from "@/hooks/use-debounced";
import { problemOf } from "@/lib/errors";

const CHECK_DELAY_MS = 400;

function constraintCheckQueryOptions(
	network: Pick<Network, "project" | "name" | "version_id">,
	constraints: readonly Constraint[],
	draft: ComponentDraft | undefined,
) {
	const { project, name, version_id } = network;
	return queryOptions({
		queryKey: [
			...getCheckNetworkConstraintsMutationKey(),
			project,
			name,
			version_id,
			constraints,
			draft ?? null,
		],
		queryFn: ({ signal }) =>
			checkNetworkConstraints(
				project,
				name,
				{
					constraints: [...constraints],
					...(draft === undefined ? {} : { draft }),
				},
				{ signal },
			),
		placeholderData: keepPreviousData,
	});
}

// The one being written goes at `at` under a name no other holds in any case: the
// check reads no name, and one still being typed would make the whole check a 422.
function checkedList(
	held: readonly Constraint[],
	at: number,
	expression: string,
): Constraint[] {
	const taken = held.filter((_, index) => index !== at).map(({ name }) => name);
	let name = "Draft";
	for (let suffix = 2; nameInUse(name, taken) !== undefined; suffix += 1) {
		name = `Draft ${suffix}`;
	}
	const list = held.slice();
	list[at] = { name, expression };
	return list;
}

const refusalOf = (expression: string) =>
	expression.trim() === ""
		? undefined
		: syntaxRefusal(expression, "constraint");

/**
 * The check of the constraint at `at` of `constraints` (`constraints.length` for a new
 * one) as `expression`, against the network's saved version, which
 * `network.version_id` names so a new version asks again, or `draft`'s component
 * operations applied to it. An earlier version is read-only and takes no check. What the browser finds
 * from the registry is reported at once, and stands until the server, asked once the
 * text has held still, answers for this text.
 */
export function useConstraintCheck({
	network,
	constraints,
	at,
	expression: given,
	draft,
}: {
	network: Pick<Network, "project" | "name" | "framework" | "version_id">;
	constraints: readonly Constraint[];
	at: number;
	expression: string;
	draft?: ComponentDraft;
}): ExpressionCheck {
	// Checked as the textarea holds it, so positions fall where the box draws them.
	const expression = given.replaceAll("\r\n", "\n");
	const settled = useDebounced(expression, CHECK_DELAY_MS);
	const placed = Number.isInteger(at) && at >= 0 && at <= constraints.length;
	const sent = useMemo(
		() => (placed ? checkedList(constraints, at, settled) : []),
		[placed, constraints, at, settled],
	);
	const sendable =
		placed && settled.trim() !== "" && refusalOf(settled) === undefined;
	const check = useQuery({
		...constraintCheckQueryOptions(network, sent, draft),
		enabled: sendable,
		// A failure shows at once; the next edit asks again.
		retry: false,
	});
	const local = useLocalCheck({ network, expression });
	const refusal = useMemo(() => refusalOf(expression), [expression]);
	const current = settled === expression;
	const answered =
		current && check.isSuccess && !check.isPlaceholderData
			? check.data.constraints[at]?.problems
			: undefined;
	const failed = current && check.isError;
	const problem = problemOf(check.error);
	const detail = problem?.detail ?? problem?.title;
	return useMemo(() => {
		const problems =
			refusal !== undefined
				? distinct([{ severity: "error" as const, ...refusal }, ...local])
				: (answered ?? (local.length > 0 ? local : undefined));
		return failed && refusal === undefined
			? { problems, failure: { detail } }
			: { problems };
	}, [refusal, answered, local, failed, detail]);
}

// One problem for each span, the first found: the browser's checks can each find the
// same fault, and a problem is listed once.
function distinct(
	problems: readonly ConstraintCheckProblem[],
): ConstraintCheckProblem[] {
	return problems.filter(
		(problem, index) =>
			problems.findIndex(
				({ position, end }) =>
					position === problem.position && end === problem.end,
			) === index,
	);
}
