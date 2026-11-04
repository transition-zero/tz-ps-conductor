import "vitest";

// @vitest/browser narrows jest-dom's matcher to its own browser signature, which takes no RegExp.
declare module "vitest" {
	interface Assertion<R extends void | Promise<void> = void, T = unknown> {
		toHaveTextContent(
			text?: string | number | RegExp,
			options?: { normalizeWhitespace: boolean },
		): R;
	}
}
