import { ApiError } from "@tz-ps-composer/sdk/client";

export function isApiNotFound(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404;
}
