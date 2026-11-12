import { ApiError } from "@tz-ps-composer/sdk/client";

export function isApiNotFound(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404;
}

export function isClientError(error: unknown): boolean {
	return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export function problemDetail(error: unknown): string | undefined {
	if (!(error instanceof ApiError)) return undefined;
	const detail = (error.body as { detail?: unknown } | null)?.detail;
	return typeof detail === "string" ? detail : undefined;
}
