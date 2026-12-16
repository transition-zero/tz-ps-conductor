import type { UsageEventName, UsageEvents } from "./events";
import { track } from "./track";

export const SETTLE_MS = 1000;

const waiting = new Map<UsageEventName, ReturnType<typeof setTimeout>>();

type WithProperties = {
	[E in UsageEventName]: UsageEvents[E] extends undefined ? never : E;
}[UsageEventName];

/** Sends `event` once a run of it pauses for `SETTLE_MS`, with the last properties given:
 * Userpilot drops an event sent while another of its name waits. */
export function trackSettled<E extends WithProperties>(
	event: E,
	properties: UsageEvents[E],
): void {
	if (window.userpilot?.initialized !== 1) return;
	clearTimeout(waiting.get(event));
	waiting.set(
		event,
		setTimeout(() => {
			waiting.delete(event);
			track<WithProperties>(event, properties as UsageEvents[WithProperties]);
		}, SETTLE_MS),
	);
}

export function forgetSettled(): void {
	for (const timer of waiting.values()) clearTimeout(timer);
	waiting.clear();
}
