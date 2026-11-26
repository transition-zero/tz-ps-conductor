import { onTestFinished } from "vitest";

/**
 * Makes every element of `type` report clipped text for the rest of the test.
 *
 * jsdom lays nothing out, so every element measures zero and nothing is ever clipped.
 *
 * @example
 * clipEvery(HTMLAnchorElement);
 */
export function clipEvery(type: { prototype: Element }) {
	Object.defineProperty(type.prototype, "scrollWidth", {
		configurable: true,
		get: () => 400,
	});
	onTestFinished(() => {
		Reflect.deleteProperty(type.prototype, "scrollWidth");
	});
}
