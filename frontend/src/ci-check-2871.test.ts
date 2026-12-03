import { describe, expect, it } from "vitest";

describe("the #2871 tests gate", () => {
	it("fails on purpose, so tests stays red", () => {
		expect(1).toBe(2);
	});
});
