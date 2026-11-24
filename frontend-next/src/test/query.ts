import { notifyManager } from "@tanstack/react-query";

/**
 * Settles once React Query has told its observers of a change and their components
 * have been handed it: the observer hears on one scheduler turn, and the React
 * subscription, batched through `notifyManager.batchCalls`, on the next.
 */
export function queryObserversNotified(): Promise<void> {
	return new Promise((resolve) =>
		notifyManager.schedule(() => notifyManager.schedule(resolve)),
	);
}
