import { useQuery } from "@tanstack/react-query";
import type {
	Constraint,
	ConstraintCheck,
	ConstraintCheckProblem,
} from "@tz-ps-conductor/sdk/generated/model";
import { useCallback, useState } from "react";
import { constraintNameKey } from "@/features/constraints/constraint-draft";
import type { ConstraintCheckSource } from "@/features/constraints/use-constraint-check-context";
import type { DraftRow } from "@/features/drafts/draft";
import { constraintCheckQueryOptions } from "@/features/expressions/use-constraint-check";

export type ExpressionMarks = (
	row: DraftRow,
) => readonly ConstraintCheckProblem[] | undefined;

interface Answered {
	sent: readonly Constraint[];
	answer: ConstraintCheck;
}

const asText = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * The server's problems with each expression of the list `source` holds, checked as one
 * list, or none while `source` is absent. A row keeps the marks of the last answer while
 * its name and expression are those that answer was for, so a check under way after a
 * write leaves the other rows marked.
 */
export function useConstraintMarks(
	source: ConstraintCheckSource | undefined,
): ExpressionMarks | undefined {
	const constraints = source?.constraints ?? [];
	const check = useQuery({
		...constraintCheckQueryOptions(
			source?.network ?? { project: "", name: "", version_id: "" },
			constraints,
			source?.draft,
		),
		enabled: source !== undefined && constraints.length > 0,
		placeholderData: undefined,
		retry: false,
	});
	const answer =
		check.isSuccess && !check.isPlaceholderData ? check.data : undefined;
	const [held, setHeld] = useState<Answered>();
	if (
		answer !== undefined &&
		(held?.answer !== answer || held.sent !== constraints)
	) {
		setHeld({ sent: constraints, answer });
	}
	const marks = useCallback<ExpressionMarks>(
		(row) => {
			if (held === undefined || row.status === "deleted") return undefined;
			const key = constraintNameKey(asText(row.body.name));
			const expression = asText(row.body.expression);
			const at = held.sent.findIndex(
				(each) =>
					constraintNameKey(each.name) === key &&
					each.expression === expression,
			);
			const problems = held.answer.constraints[at]?.problems;
			return problems === undefined || problems.length === 0
				? undefined
				: problems;
		},
		[held],
	);
	return source === undefined ? undefined : marks;
}
