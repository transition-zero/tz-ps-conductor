import { expect, test } from "vitest";
import { useStore } from "zustand";

test("zustand's other exports reach a test through the mock", () => {
	expect(useStore).toBeTypeOf("function");
});
