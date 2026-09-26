import { ApiError } from "#/sdk/client";
import type { Error as Problem } from "#/sdk/generated/model/error";

export type { Problem };

export function readProblem(error: unknown): Problem | undefined {
	if (!(error instanceof ApiError) || typeof error.body !== "object") {
		return undefined;
	}
	const body = error.body as Partial<Problem> | null;
	return typeof body?.type === "string" && typeof body.detail === "string"
		? (body as Problem)
		: undefined;
}

export function problemSlug(problem: Problem): string {
	return problem.type.replace(/^\/problems\//, "");
}
