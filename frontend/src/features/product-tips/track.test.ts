import { afterEach, expect, test, vi } from "vitest";
import { startUserpilot } from "#/test/usage-events";
import { track } from "./track";

test("nothing is sent before Userpilot has started", () => {
	// Arrange
	const send = vi.fn();
	window.userpilot = {
		anonymous: vi.fn(),
		reload: vi.fn(),
		track: send,
		initialized: undefined,
	};

	// Act
	track("project_created");
	window.userpilot.initialized = 1;

	// Assert
	expect(send).not.toHaveBeenCalled();
});

test("nothing is sent, and nothing throws, with no Userpilot at all", () => {
	// Act and Assert
	expect(() => track("project_created")).not.toThrow();
});

test("an event is dropped, not queued, when it comes before the start", () => {
	// Arrange
	const send = vi.fn();
	window.userpilot = {
		anonymous: vi.fn(),
		reload: vi.fn(),
		track: send,
		initialized: undefined,
	};
	track("network_deleted");

	// Act
	window.userpilot.initialized = 1;
	track("project_deleted");

	// Assert
	expect(send.mock.calls).toEqual([["project_deleted"]]);
});

test("a started Userpilot receives the event with exactly its properties", () => {
	// Arrange
	const send = startUserpilot();

	// Act
	track("run_ended", { outcome: "failed", reason: "out_of_memory" });

	// Assert
	expect(send).toHaveBeenCalledExactlyOnceWith("run_ended", {
		outcome: "failed",
		reason: "out_of_memory",
	});
});

test("a property that is a name or text, not a token or a number, is never sent", () => {
	// Arrange
	const send = startUserpilot();

	// Act
	track("network_created", { framework: "Iberia 2035" });
	track("component_added", { component_type: "gen_1; name=Solar", count: 1 });
	// @ts-expect-error a closed value only
	track("save_refused", { what: "Iberia", reason: "network-exists" });
	// @ts-expect-error a number is not a framework
	track("network_created", { framework: { name: "x" } });
	track("timesteps_changed", { count: Number.NaN });

	// Assert
	expect(send).not.toHaveBeenCalled();
});

test("a Userpilot that throws does not break the caller", () => {
	// Arrange
	const send = startUserpilot();
	send.mockImplementation(() => {
		throw new Error("boom");
	});

	// Act and Assert
	expect(() => track("project_created")).not.toThrow();
});

test("an event is typed with its own properties only", () => {
	// Arrange
	startUserpilot();

	// Act and Assert
	// @ts-expect-error project_created takes no properties
	track("project_created", { name: "x" });
	// @ts-expect-error an event not in the closed list
	track("project_opened");
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

test("in development a dropped event warns with its name and the offending key, never the value", () => {
	// Arrange
	vi.stubEnv("DEV", true);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	startUserpilot();

	// Act
	track("network_created", { framework: "Iberia 2035" });

	// Assert
	expect(warn).toHaveBeenCalledTimes(1);
	const message = String(warn.mock.calls[0]?.join(" "));
	expect(message).toContain("network_created");
	expect(message).toContain("framework");
	expect(message).not.toContain("Iberia");
});

test("in production a dropped event is silent", () => {
	// Arrange
	vi.stubEnv("DEV", false);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	startUserpilot();

	// Act
	track("network_created", { framework: "Iberia 2035" });

	// Assert
	expect(warn).not.toHaveBeenCalled();
});

test("an event that is sent does not warn in development", () => {
	// Arrange
	vi.stubEnv("DEV", true);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	startUserpilot();

	// Act
	track("network_created", { framework: "pypsa" });

	// Assert
	expect(warn).not.toHaveBeenCalled();
});
