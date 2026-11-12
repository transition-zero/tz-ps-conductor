import { ApiError } from "@tz-ps-composer/sdk/client";
import type { Error as Problem } from "@tz-ps-composer/sdk/generated/model";

/** Whether the API answered 404. */
export function isApiNotFound(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404;
}

/** Whether the API answered 4xx, which a retry would not change. */
export function isClientError(error: unknown): boolean {
	return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/** The problem details the API answered with, or null when the request never reached it. */
export function problemOf(error: unknown) {
	return error instanceof ApiError
		? (error.body as Partial<Problem> | null)
		: null;
}

/** The problem's `detail` sentence, when the API sent one. */
export function problemDetail(error: unknown): string | undefined {
	const detail = problemOf(error)?.detail;
	return typeof detail === "string" ? detail : undefined;
}
