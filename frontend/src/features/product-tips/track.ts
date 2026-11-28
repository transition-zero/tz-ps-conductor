import {
	PROPERTIES,
	type PropertyKind,
	type UsageEventName,
	type UsageEvents,
} from "./events";

const TOKEN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

type Rest<E extends UsageEventName> = UsageEvents[E] extends undefined
	? []
	: [properties: UsageEvents[E]];

function isSendable(value: unknown, kind: PropertyKind | undefined): boolean {
	if (kind === undefined) {
		return false;
	}
	if (value === undefined) {
		return true;
	}
	if (kind === "number") {
		return typeof value === "number" && Number.isFinite(value);
	}
	if (typeof value !== "string") {
		return false;
	}
	return kind === "token" ? TOKEN.test(value) : kind.includes(value);
}

function refusedKey(
	event: UsageEventName,
	properties: Record<string, unknown>,
): string | undefined {
	const kinds: Partial<Record<string, PropertyKind>> = PROPERTIES[event];
	return Object.keys(properties).find(
		(key) => !isSendable(properties[key], kinds[key]),
	);
}

/** Sends nothing until Userpilot has started, and drops an event rather than queue
 * it. An event with a key its `PROPERTIES` entry does not declare, or a value not of
 * that key's kind, is dropped. A token key's shape check does not keep names out: the
 * caller must never pass one in it. */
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
