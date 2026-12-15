import {
	type Kind,
	PROPERTIES,
	type PropertyKind,
	type UsageEventName,
	type UsageEvents,
} from "./events";

const TOKEN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
// Scenario Builder reports to the same Userpilot application, and it already sends
// some of the same names, such as `project_created`.
export const EVENT_PREFIX = "cd_";

/** The value, or nothing when a token property would refuse it and so drop the event. */
export const tokenOrNothing = (value: string): string | undefined =>
	TOKEN.test(value) ? value : undefined;

type Rest<E extends UsageEventName> = UsageEvents[E] extends undefined
	? []
	: [properties: UsageEvents[E]];

const isOptional = (kind: PropertyKind): kind is { readonly optional: Kind } =>
	typeof kind === "object" && "optional" in kind;

function isSendable(
	value: unknown,
	declared: PropertyKind | undefined,
): boolean {
	if (declared === undefined) {
		return false;
	}
	if (value === undefined) {
		return isOptional(declared);
	}
	const kind = isOptional(declared) ? declared.optional : declared;
	if (kind === "number") {
		return typeof value === "number" && Number.isFinite(value);
	}
	if (typeof value !== "string") {
		return false;
	}
	return kind === "token" ? TOKEN.test(value) : kind.includes(value);
}

type Payload = Record<string, string | number>;

function validated(
	event: string,
	properties: object | undefined,
): { payload: Payload } | { refused: string } {
	if (!Object.hasOwn(PROPERTIES, event)) {
		return { refused: "the event" };
	}
	const kinds: Partial<Record<string, PropertyKind>> =
		PROPERTIES[event as UsageEventName];
	const payload: Payload = {};
	for (const [key, value] of Object.entries(properties ?? {})) {
		if (!isSendable(value, kinds[key])) {
			return { refused: `property ${key}` };
		}
		if (value !== undefined) {
			payload[key] = value;
		}
	}
	const missing = Object.entries(kinds).find(
		([key, kind]) =>
			kind !== undefined && !isOptional(kind) && payload[key] === undefined,
	);
	if (missing !== undefined) {
		return { refused: `property ${missing[0]}` };
	}
	return { payload };
}

/** Sends nothing until Userpilot has started, and drops an event rather than queue
 * it. A token key's shape check does not keep names out: never pass one in it. */
export function track<E extends UsageEventName>(
	event: E,
	...[properties]: Rest<E>
): void {
	try {
		const userpilot = window.userpilot;
		if (userpilot?.initialized !== 1) {
			return;
		}
		const checked = validated(event, properties);
		if ("refused" in checked) {
			if (import.meta.env.DEV) {
				console.warn(
					`Usage event ${event} dropped: ${checked.refused} is not in the list, or not a closed value, token or number.`,
				);
			}
			return;
		}
		const name = `${EVENT_PREFIX}${event}`;
		if (properties === undefined) {
			userpilot.track(name);
		} else {
			userpilot.track(name, checked.payload);
		}
	} catch {}
}
