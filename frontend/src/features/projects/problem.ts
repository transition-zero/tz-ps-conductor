import { toast } from "sonner";
import { ApiError } from "#/sdk/client";
import type { Error as Problem } from "#/sdk/generated/model/error";
import type { ErrorErrorsItem } from "#/sdk/generated/model/errorErrorsItem";

export type { Problem };

export function readProblem(error: unknown): Problem | undefined {
	if (!(error instanceof ApiError) || typeof error.body !== "object") {
		return undefined;
	}
	const body = error.body as Partial<Problem> | null;
	if (typeof body?.type !== "string" || typeof body.detail !== "string") {
		return undefined;
	}
	const problem = body as Problem;
	return problem.errors === undefined || isValidationList(problem.errors)
		? problem
		: { ...problem, errors: undefined };
}

export function toastProblem(error: unknown, fallback: string) {
	toast.error(readProblem(error)?.detail ?? fallback);
}

function isValidationList(errors: unknown): boolean {
	return (
		Array.isArray(errors) &&
		errors.every(
			(entry: Partial<ErrorErrorsItem> | null) =>
				typeof entry?.location === "string" &&
				typeof entry.message === "string",
		)
	);
}

export function problemSlug(problem: Problem): string {
	return problem.type.replace(/^\/problems\//, "");
}

export interface ProblemMapping<TField extends string> {
	fields: Partial<Record<TField, string>>;
	form?: string;
}

const FIELD_BY_SLUG: Record<string, string> = {
	"project-exists": "name",
	"network-exists": "name",
	"unknown-framework": "framework",
};

/**
 * Maps an API refusal to the allowed `fields` and an optional form message.
 * Nonempty validation errors take precedence: strip a leading "body." from each
 * location, keep the first message per allowed field, and use the first unmatched
 * message for the form. Otherwise, known problem slugs route `detail` to an
 * allowed field; remaining problems use `detail` as the form message.
 * Errors not recognized by `readProblem` produce a generic form message.
 */
export function mapProblem<TField extends string>(
	error: unknown,
	fields: readonly TField[],
): ProblemMapping<TField> {
	const isField = (name: string): name is TField =>
		(fields as readonly string[]).includes(name);
	const problem = readProblem(error);
	if (problem === undefined) {
		return { fields: {}, form: "Something went wrong. Try again." };
	}
	if (problem.errors?.length) {
		const mapping: ProblemMapping<TField> = { fields: {} };
		for (const { location, message } of problem.errors) {
			const name = location.replace(/^body\./, "");
			if (isField(name)) {
				mapping.fields[name] ??= message;
			} else {
				mapping.form ??= message;
			}
		}
		return mapping;
	}
	const name = FIELD_BY_SLUG[problemSlug(problem)];
	return name !== undefined && isField(name)
		? { fields: { [name]: problem.detail } as Partial<Record<TField, string>> }
		: { fields: {}, form: problem.detail };
}
