import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { DRAFT_STORE, draftKey } from "@/features/drafts/store";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { arrange, field, NETWORK } from "@/test/components";
import { storeInIndexedDb } from "@/test/indexed-db";
import { act, renderWithRouter, screen } from "@/test/render";
import { capabilities, server } from "@/test/server";

const FIELDS = {
	generators: [
		field("bus", { value_type: "string", required: true, rank: 1 }),
		field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	],
};

function generator(name: string, p_nom: number): ComponentBody {
	return { component_type: "Generator", name, bus: "Z1", p_nom };
}

function arrangeVersion(
	currentVersion: string,
	rows: ComponentBody[],
	mcp: boolean,
) {
	arrange({ fields: FIELDS, rows: { generators: rows }, currentVersion });
	server.use(getGetCapabilitiesMockHandler(capabilities({ mcp })));
}

async function openGenerators() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
}

test("with MCP on, components an MCP client adds show in the open tab within one poll", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeVersion("v7", [generator("Z1 gas", 1600)], true);
	await openGenerators();

	// Act
	arrangeVersion(
		"v8",
		[generator("Z1 gas", 1600), generator("Z9 solar", 400)],
		true,
	);
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	expect(
		await screen.findByTestId(gridTestId.cell("Z9 solar", "name")),
	).toBeVisible();
});

test("with MCP off, the open tab is not polled", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	arrangeVersion("v7", [generator("Z1 gas", 1600)], false);
	await openGenerators();

	// Act
	arrangeVersion(
		"v8",
		[generator("Z1 gas", 1600), generator("Z9 solar", 400)],
		false,
	);
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS * 2));

	// Assert
	expect(screen.queryByTestId(gridTestId.cell("Z9 solar", "name"))).toBeNull();
});

test("with a draft open, a new version shows its rows and the stale-draft band", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	storeInIndexedDb("conductor", DRAFT_STORE, draftKey("gb", "zonal"), {
		baseVersion: "v7",
		entries: [
			{
				op: "update",
				type: "generators",
				name: "Z1 gas",
				patch: { p_nom: 1700 },
				before: { p_nom: 1600 },
			},
		],
		series: {},
	});
	arrangeVersion("v7", [generator("Z1 gas", 1600)], true);
	await openGenerators();

	// Act
	arrangeVersion(
		"v8",
		[generator("Z1 gas", 1600), generator("Z9 solar", 400)],
		true,
	);
	await act(async () => vi.advanceTimersByTimeAsync(RUN_POLL_MS));

	// Assert
	expect(
		await screen.findByRole("region", { name: "Draft behind" }),
	).toBeVisible();
	expect(
		await screen.findByTestId(gridTestId.cell("Z9 solar", "name")),
	).toBeVisible();
});
