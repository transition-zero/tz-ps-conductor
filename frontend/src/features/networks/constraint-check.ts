import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { Constraint } from "@tz-ps-conductor/sdk/generated/model/constraint";
import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model/constraintCheckProblem";
import type { ConstraintQuantity } from "@tz-ps-conductor/sdk/generated/model/constraintQuantity";
import type { DerivedValue } from "@tz-ps-conductor/sdk/generated/model/derivedValue";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { QuantityMatchCount } from "@tz-ps-conductor/sdk/generated/model/quantityMatchCount";
import {
	checkNetworkConstraints,
	checkNetworkDerivedValues,
	getCheckNetworkConstraintsMutationKey,
	getCheckNetworkDerivedValuesMutationKey,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useEffect, useState } from "react";
import { nameInUse } from "#/features/forms/names";
import { formatCount, plural } from "#/lib/format-number";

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

export function derivedValueCheckQueryOptions(
	network: Network,
	derivedValues: readonly DerivedValue[],
) {
	const { project, name } = network;
	return queryOptions({
		queryKey: [
			...getCheckNetworkDerivedValuesMutationKey(),
			project,
			name,
			network.version_id,
			derivedValues,
		],
		queryFn: ({ signal }) =>
			checkNetworkDerivedValues(
				project,
				name,
				{ derived_values: [...derivedValues] },
				{ signal },
			),
		placeholderData: keepPreviousData,
	});
}

interface Draft {
	name: string;
	expression: string;
}

// The list a check is sent, with the draft at `at` under a name nothing else in the list
// holds in any case, so a name still being typed cannot make the whole check a 422.
export function draftList<T extends Draft>(
	held: readonly T[],
	at: number,
	draft: Draft,
): (T | Draft)[] {
	const others = held.filter((_, index) => index !== at);
	const taken = others.map(({ name }) => name);
	let name = draft.name.trim() || "Draft";
	for (let suffix = 2; nameInUse(name, taken) !== undefined; suffix += 1) {
		name = `Draft ${suffix}`;
	}
	const list: (T | Draft)[] = held.slice();
	list[at] = { name, expression: draft.expression };
	return list;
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
