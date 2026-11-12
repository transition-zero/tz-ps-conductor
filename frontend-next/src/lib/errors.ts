import { ApiError } from "@tz-ps-composer/sdk/client";
import type { Error as Problem } from "@tz-ps-composer/sdk/generated/model";

export function isApiNotFound(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404;
}

export function problemOf(error: unknown) {
	return error instanceof ApiError
		? (error.body as Partial<Problem> | null)
		: null;
}

export function isClientError(error: unknown): boolean {
	return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export function problemDetail(error: unknown): string | undefined {
	if (!(error instanceof ApiError)) return undefined;
	const detail = (error.body as { detail?: unknown } | null)?.detail;
	return typeof detail === "string" ? detail : undefined;
}
