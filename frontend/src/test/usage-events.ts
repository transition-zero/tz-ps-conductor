import { vi } from "vitest";

/** A started Userpilot, so `track` sends; returns the spy that receives each event. */
export function startUserpilot() {
	const track = vi.fn();
	window.userpilot = {
		anonymous: vi.fn(),
		reload: vi.fn(),
		track,
		initialized: 1,
	};
	return track;
}
