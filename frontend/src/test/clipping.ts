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

/**
 * Collects the ResizeObserver callbacks that the code under test makes, so the test
 * can call them. Install it after the first render, or the callbacks of every other
 * component arrive too.
 *
 * @example
 * const resize = captureResizeObservers();
 * resize();
 */
export function captureResizeObservers() {
	const callbacks: ResizeObserverCallback[] = [];
	const made = globalThis.ResizeObserver;
	globalThis.ResizeObserver = class {
		constructor(callback: ResizeObserverCallback) {
			callbacks.push(callback);
		}
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver;
	onTestFinished(() => {
		globalThis.ResizeObserver = made;
	});
	return (entries: ResizeObserverEntry[] = []) => {
		for (const callback of callbacks) {
			callback(entries, {} as ResizeObserver);
		}
	};
}
