import { ApiError } from "@tz-ps-composer/sdk/client";

export function isApiNotFound(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404;
}

export function isClientError(error: unknown): boolean {
	return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export function problemOf(error: unknown) {
	return error instanceof ApiError
		? (error.body as { type?: string; detail?: string } | null)
		: null;
}
