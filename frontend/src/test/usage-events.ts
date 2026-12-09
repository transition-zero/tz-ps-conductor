import { vi } from "vitest";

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
