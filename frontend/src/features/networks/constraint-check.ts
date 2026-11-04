import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatCount, plural } from "#/lib/format-number";
import type { Constraint } from "#/sdk/generated/model/constraint";
import type { ConstraintCheckProblem } from "#/sdk/generated/model/constraintCheckProblem";
import type { ConstraintQuantity } from "#/sdk/generated/model/constraintQuantity";
import type { Network } from "#/sdk/generated/model/network";
import type { QuantityMatchCount } from "#/sdk/generated/model/quantityMatchCount";
import {
	checkNetworkConstraints,
	getCheckNetworkConstraintsMutationKey,
} from "#/sdk/generated/networks/networks";

export const CHECK_DELAY_MS = 400;

export function constraintCheckQueryOptions(
	network: Network,
	constraints: readonly Constraint[],
) {
	const { project, name } = network;
	return queryOptions({
		queryKey: [
			...getCheckNetworkConstraintsMutationKey(),
			project,
			name,
			network.version_id,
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

export function useDebounced<T>(value: T, delay = CHECK_DELAY_MS): T {
	const [settled, setSettled] = useState(value);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(value), delay);
		return () => clearTimeout(timer);
	}, [value, delay]);
	return settled;
}

export function errorsOf(problems: readonly ConstraintCheckProblem[]) {
	return problems.filter(({ severity }) => severity === "error");
}

export function warningsOf(problems: readonly ConstraintCheckProblem[]) {
	return problems.filter(({ severity }) => severity === "warning");
}

// A variable that some components fix is a capacity: its variables are the extendable
// components and its constants the fixed ones. Any other quantity is a count of the
// components it matches.
export function describeMatches(
	count: QuantityMatchCount,
	vocabulary: readonly ConstraintQuantity[],
): string {
	const kind = vocabulary.find(({ name }) => name === count.quantity)?.kind;
	if (count.variables + count.constants === 0) {
		return `${count.quantity}: matches nothing`;
	}
	if (kind === "variable" && count.constants > 0) {
		return `${count.quantity}: ${formatCount(count.variables)} extendable, ${formatCount(count.constants)} fixed`;
	}
	return `${count.quantity}: ${plural(count.variables + count.constants, "component")}`;
}
