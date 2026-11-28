import { CLOSED_VALUES, type UsageEventName, type UsageEvents } from "./events";

const TOKEN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

type Rest<E extends UsageEventName> = UsageEvents[E] extends undefined
	? []
	: [properties: UsageEvents[E]];

function isSendable(
	value: unknown,
	closed: readonly string[] | undefined,
): boolean {
	if (value === undefined) {
		return true;
	}
	if (typeof value === "number") {
		return Number.isFinite(value);
	}
	if (typeof value !== "string") {
		return false;
	}
	return closed === undefined ? TOKEN.test(value) : closed.includes(value);
}

function refusedKey(
	event: UsageEventName,
	properties: Record<string, unknown>,
): string | undefined {
	const closed = CLOSED_VALUES[event];
	return Object.keys(properties).find(
		(key) => !isSendable(properties[key], closed?.[key]),
	);
}

/** Sends nothing until Userpilot has started, and drops an event rather than queue
 * it. A number passes; a string of a key with a closed list must be on that event's
 * list, and a string of any other key need only look like a lower-case token. That
 * shape check does not keep names out: the caller must never pass one in an open key. */
export function track<E extends UsageEventName>(
	event: E,
	...[properties]: Rest<E>
): void {
	try {
		const userpilot = window.userpilot;
		if (!userpilot?.initialized) {
			return;
		}
		const refused =
			properties === undefined
				? undefined
				: refusedKey(event, properties as Record<string, unknown>);
		if (refused !== undefined) {
			if (import.meta.env.DEV) {
				console.warn(
					`Usage event ${event} dropped: property ${refused} is not a closed value, token or number.`,
				);
			}
			return;
		}
		if (properties === undefined) {
			userpilot.track(event);
		} else {
			userpilot.track(event, properties);
		}
	} catch {}
}
