import { useQueries } from "@tanstack/react-query";
import type {
	Constraint,
	ConstraintCheck,
	ConstraintCheckProblem,
} from "@tz-ps-conductor/sdk/generated/model";
import { useCallback, useState } from "react";
import { tickId } from "@/features/components/utils";
import type { ConstraintCheckSource } from "@/features/constraints/use-constraint-check-context";
import type { DraftRow } from "@/features/drafts/draft";
import { constraintCheckQueryOptions } from "@/features/expressions/use-constraint-check";

export type ExpressionMarks = (
	row: DraftRow,
) => readonly ConstraintCheckProblem[] | undefined;

interface Answered {
	// The version the answer was checked on.
	at: string;
	keys: readonly string[];
	sent: readonly Constraint[];
	answer: ConstraintCheck;
}

const asText = (value: unknown) => (typeof value === "string" ? value : "");

// A draft is checked on its own base, which a newer saved version leaves as it was.
const checkedOn = (source: ConstraintCheckSource) =>
	source.draft?.version_id ?? source.network.version_id ?? "";

/**
 * The server's problems with each expression of the list `source` holds, checked as one
 * list, or none while `source` is absent. A row sent keeps the marks of the last answer
 * while its name and expression are those that answer was for, so a check under way
 * after a write leaves the other rows marked. A check that fails, or one on another
 * version, drops every mark until the next answer.
 */
export function useConstraintMarks(
	source: ConstraintCheckSource | undefined,
): ExpressionMarks | undefined {
	const constraints = source?.constraints ?? [];
	// No query at all without a list to check, so a page of components holds none.
	const asked =
		source === undefined || constraints.length === 0
			? []
			: [
					{
						...constraintCheckQueryOptions(
							source.network,
							constraints,
							source.draft,
						),
						placeholderData: undefined,
						retry: false,
					},
				];
	const [check] = useQueries({ queries: asked });
	const answer =
		check?.isSuccess && !check.isPlaceholderData ? check.data : undefined;
	const [held, setHeld] = useState<Answered>();
	const at = source === undefined ? undefined : checkedOn(source);
	// An answer on another version is dropped, not kept hidden, so a draft that later
	// rests on that version again never brings it back.
	if (held !== undefined && (check?.isError || held.at !== at)) {
		setHeld(undefined);
	}
	if (
		source !== undefined &&
		answer !== undefined &&
		(held?.answer !== answer || held.sent !== constraints)
	) {
		setHeld({
			at: checkedOn(source),
			keys: source.keys,
			sent: constraints,
			answer,
		});
	}
	const marks = useCallback<ExpressionMarks>(
		(row) => {
			if (held === undefined || held.at !== at) return undefined;
			const index = held.keys.indexOf(tickId(row));
			const sent = held.sent[index];
			if (
				sent === undefined ||
				row.status === "deleted" ||
				sent.name !== asText(row.body.name) ||
				sent.expression !== asText(row.body.expression)
			)
				return undefined;
			const problems = held.answer.constraints[index]?.problems;
			return problems === undefined || problems.length === 0
				? undefined
				: problems;
		},
		[held, at],
	);
	return source === undefined ? undefined : marks;
}
