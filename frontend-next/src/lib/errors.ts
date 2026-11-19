import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { Error as Problem } from "@tz-ps-conductor/sdk/generated/model";

export function isApiNotFound(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404;
}

export function isClientError(error: unknown): boolean {
	return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export function problemOf(error: unknown) {
	return error instanceof ApiError
		? (error.body as Partial<Problem> | null)
		: null;
}
