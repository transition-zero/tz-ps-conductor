import { afterEach, expect, expectTypeOf, test, vi } from "vitest";
import { startUserpilot } from "@/test/usage-events";
import type { PROPERTIES } from "./events";
import { track } from "./track";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

function notStartedUserpilot() {
	const send = vi.fn();
	window.userpilot = {
		anonymous: vi.fn(),
		reload: vi.fn(),
		track: send,
		// The loader script's value until the SDK starts.
		initialized: -1,
	};
	return send;
}

test("nothing is sent before Userpilot has started", () => {
	// Arrange
	const send = notStartedUserpilot();

	// Act
	track("project_renamed");

	// Assert
	expect(send).not.toHaveBeenCalled();
});

test("nothing is sent, and nothing throws, with no Userpilot at all", () => {
	// Act and Assert
	expect(() => track("project_renamed")).not.toThrow();
});

test("an event is dropped, not queued, when it comes before the start", () => {
	// Arrange
	const send = notStartedUserpilot();
	track("draft_discarded");

	// Act
	if (window.userpilot) window.userpilot.initialized = 1;
	track("projects_deleted", { count: 2 });

	// Assert
	expect(send.mock.calls).toEqual([["cd_projects_deleted", { count: 2 }]]);
});

test("Userpilot receives each event under the cd_ prefix, apart from Scenario Builder's", () => {
	// Arrange
	const send = notStartedUserpilot();
	if (window.userpilot) window.userpilot.initialized = 1;

	// Act
	track("project_created", { source: "dialog" });
	track("docs_opened");

	// Assert
	expect(send.mock.calls).toEqual([
		["cd_project_created", { source: "dialog" }],
		["cd_docs_opened"],
	]);
});

test("a started Userpilot receives the event with exactly its properties", () => {
	// Arrange
	const send = startUserpilot();

	// Act
	track("run_ended", { outcome: "failed", reason: "out_of_memory" });
	track("version_restored");

	// Assert
	expect(send.mock.calls).toEqual([
		["run_ended", { outcome: "failed", reason: "out_of_memory" }],
		["version_restored"],
	]);
});

test("each closed value of an event is sent", () => {
	// Arrange
	const send = startUserpilot();

	// Act
	track("results_exported", { what: "grid_selection" });
	track("results_exported", { what: "series", table: "generator.p_max_pu" });
	track("network_edited", { what: "weightings" });
	track("run_started", { framework: "pypsa", saved_first: "yes" });
	track("network_imported", { framework: "pypsa", outcome: "cancelled" });
	track("version_save_refused", {
		what: "components,series,constraints",
		reason: "stale",
	});

	// Assert
	expect(send).toHaveBeenCalledTimes(6);
});

test("a property that is a name or text, not a token or a number, is never sent", () => {
	// Arrange
	const send = startUserpilot();

	// Act
	track("network_created", { framework: "Iberia 2035", source: "blank" });
	track("results_exported", { what: "grid", table: "gen_1; name=Solar" });
	// @ts-expect-error a closed value only
	track("version_save_refused", { what: "Iberia", reason: "stale" });
	// @ts-expect-error the kinds in their fixed order only
	track("version_save_refused", { what: "series,components", reason: "stale" });
	// @ts-expect-error a closed value of another event
	track("project_created", { source: "copy" });
	// @ts-expect-error a closed value of another event
	track("network_edited", { what: "grid" });
	// @ts-expect-error an object is not a framework
	track("network_created", { framework: { name: "x" }, source: "copy" });
	track("projects_deleted", { count: Number.NaN });

	// Assert
	expect(send).not.toHaveBeenCalled();
});

test("a key the event does not declare is never sent", () => {
	// Arrange
	const send = startUserpilot();
	const properties = { count: 1, project: "iberia" };

	// Act
	track("projects_deleted", properties);

	// Assert
	expect(send).not.toHaveBeenCalled();
});

test("a number where the event takes a closed value or a token is never sent", () => {
	// Arrange
	const send = startUserpilot();

	// Act
	// @ts-expect-error a closed value only
	track("results_exported", { what: 1 });
	// @ts-expect-error a token only
	track("network_created", { framework: 2035, source: "blank" });

	// Assert
	expect(send).not.toHaveBeenCalled();
});

test("an event not in the list is never sent", () => {
	// Arrange
	const send = startUserpilot();

	// Act
	(track as (event: string) => void)("project_opened");

	// Assert
	expect(send).not.toHaveBeenCalled();
});

test("Userpilot receives a fresh object holding only the declared values", () => {
	// Arrange
	const send = startUserpilot();
	const properties = Object.assign(Object.create({ project: "iberia" }), {
		count: 2,
	});

	// Act
	track("projects_deleted", properties);

	// Assert
	const sent = send.mock.calls[0]?.[1];
	expect(sent).not.toBe(properties);
	expect(sent).toStrictEqual({ count: 2 });
});

test("an event missing a key it requires is never sent", () => {
	// Arrange
	const send = startUserpilot();

	// Act
	track("projects_deleted", {} as { count: number });
	track("network_created", { source: "blank" } as {
		framework: string;
		source: "blank";
	});

	// Assert
	expect(send).not.toHaveBeenCalled();
});

test("a key with a closed list cannot be declared to take any token", () => {
	// Assert
	expectTypeOf<{
		source: "token";
	}>().not.toExtend<(typeof PROPERTIES)["project_created"]>();
});

test("a Userpilot that throws does not break the caller", () => {
	// Arrange
	const send = startUserpilot();
	send.mockImplementation(() => {
		throw new Error("boom");
	});

	// Act and Assert
	expect(() => track("project_renamed")).not.toThrow();
});

test("an event is typed with its own properties only", () => {
	// Arrange
	startUserpilot();

	// Act and Assert
	// @ts-expect-error project_renamed takes no properties
	track("project_renamed", { name: "x" });
	// @ts-expect-error an event not in the list
	track("project_opened");
});

test("in development a dropped event warns with its name and the offending key, never the value", () => {
	// Arrange
	vi.stubEnv("DEV", true);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	startUserpilot();

	// Act
	track("network_created", { framework: "Iberia 2035", source: "blank" });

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
	track("network_created", { framework: "Iberia 2035", source: "blank" });

	// Assert
	expect(warn).not.toHaveBeenCalled();
});

test("an event that is sent does not warn in development", () => {
	// Arrange
	vi.stubEnv("DEV", true);
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	startUserpilot();

	// Act
	track("network_created", { framework: "pypsa", source: "copy" });

	// Assert
	expect(warn).not.toHaveBeenCalled();
});
