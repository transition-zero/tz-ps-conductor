import { vi } from "vitest";
import { EVENT_PREFIX } from "@/features/product-tips/track";

/** Records each event by its catalogue name, so a test reads `run_ended` where
 * Userpilot receives `cd_run_ended`. A name sent without the prefix is recorded
 * whole, so the test fails. */
export function startUserpilot() {
	const track = vi.fn();
	window.userpilot = {
		anonymous: vi.fn(),
		reload: vi.fn(),
		track: (name: string, ...rest: unknown[]) =>
			track(
				name.startsWith(EVENT_PREFIX) ? name.slice(EVENT_PREFIX.length) : name,
				...rest,
			),
		initialized: 1,
	};
	return track;
}
