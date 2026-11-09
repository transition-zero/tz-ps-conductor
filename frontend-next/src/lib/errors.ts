import { ApiError } from "@tz-ps-composer/sdk/client";

export function isNotFound(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404;
}
