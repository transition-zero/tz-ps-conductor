import { onTestFinished, vi } from "vitest";

/**
 * Holds every timer set for `ms` until `release` runs them, however long the test takes.
 * A faked clock would also stop the timers the testing library and the network layer wait on.
 */
export function holdTimers(ms: number) {
	const { setTimeout: set, clearTimeout: clear } = globalThis;
	const pending = new Map<unknown, () => void>();
	const setSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
		run: (...args: unknown[]) => void,
		delay?: number,
		...args: unknown[]
	) => {
		// Node's own timers, such as undici's, pass their state as these arguments.
		if (delay !== ms) return set(run, delay, ...args);
		const handle = set(() => {}, 2 ** 30);
		pending.set(handle, () => run(...args));
		return handle;
	}) as typeof setTimeout);
	const clearSpy = vi
		.spyOn(globalThis, "clearTimeout")
		.mockImplementation((handle) => {
			pending.delete(handle);
			clear(handle);
		});
	const restore = () => {
		setSpy.mockRestore();
		clearSpy.mockRestore();
	};
	onTestFinished(() => {
		restore();
		for (const handle of pending.keys())
			clear(handle as ReturnType<typeof setTimeout>);
	});
	return {
		held: () => pending.size,
		release: () => {
			const runs = [...pending];
			pending.clear();
			for (const [handle, run] of runs) {
				clear(handle as ReturnType<typeof setTimeout>);
				run();
			}
		},
	};
}
