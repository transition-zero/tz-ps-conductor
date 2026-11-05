import { CLOSED_VALUES, type UsageEventName, type UsageEvents } from "./events";

const TOKEN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

type Rest<E extends UsageEventName> = UsageEvents[E] extends undefined
	? []
	: [properties: UsageEvents[E]];

function isSendable(properties: Record<string, unknown>): boolean {
	return Object.entries(properties).every(([key, value]) => {
		if (value === undefined) {
			return true;
		}
		if (typeof value === "number") {
			return Number.isFinite(value);
		}
		if (typeof value !== "string") {
			return false;
		}
		const closed = CLOSED_VALUES[key];
		return closed === undefined ? TOKEN.test(value) : closed.includes(value);
	});
}

/** Sends nothing until Userpilot has started, and drops an event rather than queue
 * it. A property that is a number or a closed value passes; any other string is a
 * name or text, and the whole event is dropped. */
export function track<E extends UsageEventName>(
	event: E,
	...[properties]: Rest<E>
): void {
	try {
		const userpilot = window.userpilot;
		if (!userpilot?.initialized) {
			return;
		}
		if (
			properties !== undefined &&
			!isSendable(properties as Record<string, unknown>)
		) {
			return;
		}
		if (properties === undefined) {
			userpilot.track(event);
		} else {
			userpilot.track(event, properties);
		}
	} catch {}
}
