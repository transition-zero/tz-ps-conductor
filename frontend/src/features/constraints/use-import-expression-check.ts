import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ConstraintCheckSource } from "@/features/constraints/use-constraint-check-context";
import { constraintCheckQueryOptions } from "@/features/expressions/use-constraint-check";
import { problemOf } from "@/lib/errors";

const NO_NETWORK = { project: "", name: "", version_id: "" };

export interface ImportExpressionCheck {
	errors: ReadonlyMap<string, string>;
	// Present when the server's check failed, which leaves only the errors found here.
	failed?: { detail: string | undefined };
}

/**
 * The first error for each of `expressions` that has one, checked against `source` as
 * the form checks an expression. Undefined while there is nothing to check yet or the
 * check is asked.
 */
export function useImportExpressionCheck(
	source: ConstraintCheckSource | undefined,
	expressions: readonly string[] | undefined,
): ImportExpressionCheck | undefined {
	const { t } = useLingui();
	// The API refuses the whole check for one expression holding NUL, so such an
	// expression is refused here and the rest are still sent.
	const sent = useMemo(
		() =>
			(expressions ?? [])
				.filter((expression) => !expression.includes("\0"))
				.map((expression, index) => ({
					name: `Import ${index + 1}`,
					expression,
				})),
		[expressions],
	);
	const network = source?.network;
	const check = useQuery({
		...constraintCheckQueryOptions(network ?? NO_NETWORK, sent, source?.draft),
		enabled: network !== undefined && sent.length > 0,
		retry: false,
	});
	const problem = problemOf(check.error);
	const detail = problem?.detail ?? problem?.title;
	return useMemo(() => {
		if (expressions === undefined) return undefined;
		const errors = new Map<string, string>();
		for (const expression of expressions)
			if (expression.includes("\0"))
				errors.set(expression, t`An expression cannot hold the NUL character`);
		if (sent.length === 0) return { errors };
		if (check.isError) return { errors, failed: { detail } };
		if (!check.isSuccess || check.isPlaceholderData) return undefined;
		for (const [index, { expression }] of sent.entries()) {
			const error = check.data.constraints[index]?.problems.find(
				(each) => each.severity === "error",
			);
			if (error !== undefined) errors.set(expression, error.message);
		}
		return { errors };
	}, [
		expressions,
		sent,
		check.isError,
		check.isSuccess,
		check.isPlaceholderData,
		check.data,
		detail,
		t,
	]);
}
