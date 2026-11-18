import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model/constraintCheckProblem";
import type { ConstraintQuantity } from "@tz-ps-conductor/sdk/generated/model/constraintQuantity";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { ProblemSeverity } from "@tz-ps-conductor/sdk/generated/model/problemSeverity";
import { useMemo } from "react";
import type { Range } from "#/lib/expressions/expression-text";
import { underlined, utf16Range } from "#/lib/expressions/position";
import type { ExpressionMode } from "#/lib/expressions/syntax";
import { errorsOf, warningsOf } from "./constraint-check";
import { useLocalCheck } from "./local-check";

/** A save's refusal of `expression`, in code points. */
export interface Refused {
	expression: string;
	position: number;
	end: number | null;
}

/** A problem's range in UTF-16 units, as the textarea counts. */
export interface Located {
	start: number;
	end: number;
	severity: ProblemSeverity;
	message: string;
}

export interface ExpressionProblems {
	located: Located[];
	/** The message for the field's icon: the first error. */
	error: string | undefined;
	warnings: ConstraintCheckProblem[];
	/** The problem a caret at `cursor` is in, an error before a warning. */
	atCursor: Located | undefined;
	/** The names the framework does not have, in UTF-16 units. */
	unknown: Range[];
}

/**
 * Every problem of `expression` at its range. `problems` is the check's, and
 * `evaluation` the one a calculation reported; each is `undefined` until it describes
 * `expression`. Until the check describes it, the browser's own check of the live text
 * stands in for it.
 */
export function useExpressionProblems({
	network,
	mode,
	vocabulary,
	expression,
	cursor,
	refused,
	problems,
	evaluation,
}: {
	network: Network;
	mode: ExpressionMode;
	vocabulary: readonly ConstraintQuantity[];
	expression: string;
	cursor: number;
	refused: Refused | undefined;
	problems: readonly ConstraintCheckProblem[] | undefined;
	evaluation: ConstraintCheckProblem | null | undefined;
}): ExpressionProblems {
	const local = useLocalCheck({ network, mode, vocabulary, expression });
	const refusal = problems === undefined ? local.refusal : undefined;
	return useMemo(() => {
		const errors = [
			...(refusal === undefined
				? []
				: [{ ...refusal, severity: "error" as const }]),
			...errorsOf(problems ?? []),
			...(evaluation?.severity === "error" ? [evaluation] : []),
		];
		const warnings = warningsOf(problems ?? []);
		const pieces: {
			position: number | null;
			end: number | null;
			severity: ProblemSeverity;
			message: string;
		}[] = [
			...(refused === undefined || refused.expression !== expression
				? []
				: [{ ...refused, severity: "error" as const, message: "" }]),
			...errors,
			...warnings,
		];
		const located = pieces.flatMap(({ position, end, severity, message }) =>
			position === null
				? []
				: [
						{
							...(end === null
								? underlined(expression, position)
								: utf16Range(expression, position, end)),
							severity,
							message,
						},
					],
		);
		const here = located
			.filter(({ start, end }) => start <= cursor && cursor <= end)
			.filter(({ message }) => message !== "")
			.sort(
				(a, b) =>
					Number(b.severity === "error") - Number(a.severity === "error") ||
					a.end - a.start - (b.end - b.start),
			);
		return {
			located,
			error: errors[0]?.message,
			warnings,
			atCursor: here[0],
			unknown: local.unknown,
		};
	}, [
		expression,
		cursor,
		refusal,
		refused,
		problems,
		evaluation,
		local.unknown,
	]);
}
