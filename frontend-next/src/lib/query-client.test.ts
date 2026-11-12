import { ApiError } from "@tz-ps-composer/sdk/client";
import { expect, test } from "vitest";
import { createQueryClient } from "./query-client";

const retry = createQueryClient().getDefaultOptions().queries?.retry as (
	failureCount: number,
	error: unknown,
) => boolean;

test("a 4xx is not retried", () => {
	expect(retry(0, new ApiError(404, null))).toBe(false);
});

test("any other error is retried three times", () => {
	expect([0, 1, 2, 3].map((n) => retry(n, new ApiError(500, null)))).toEqual([
		true,
		true,
		true,
		false,
	]);
});
