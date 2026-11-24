import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getGetNetworkMockHandler,
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSnapshotWeightingsMockHandler,
	getWriteNetworkSnapshotWeightingsMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { http } from "msw";
import { expect, test } from "vitest";
import { framework, network, version } from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

// The tests named after a scenario of time_axis_weightings.feature are that scenario;
// the others are not in it.

const PYPSA_WEIGHTINGS = ["objective", "generators", "stores"] as const;

interface Written {
	ifMatch: string | null;
	weightings: Record<string, unknown[]>;
	title?: string;
}

function givenNetwork(
	timesteps: string[],
	{
		framework: frameworkName = "PyPSA",
		weighting = 1,
		values,
	}: { framework?: string; weighting?: number; values?: number[] } = {},
) {
	const names = frameworkName === "PyPSA" ? PYPSA_WEIGHTINGS : [];
	const state = {
		network: network("Iberia 2035", "iberia-base", {
			framework: frameworkName,
			version_id: "v-7",
			timesteps,
		}) as Network,
		weightings: Object.fromEntries(
			names.map((name) => [name, values ?? timesteps.map(() => weighting)]),
		) as Record<string, number[]>,
		// The version the weightings read answers with, when it is not the network's.
		weightingsVersion: undefined as string | undefined,
		weightingsRead: undefined as Promise<void> | undefined,
		weightingsReadFails: false,
		ifMatches: [] as (string | null)[],
		written: [] as Written[],
		weightingReads: 0,
	};
	server.use(
		getGetFrameworkMockHandler(framework(frameworkName)),
		getGetNetworkMockHandler(() => state.network),
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: state.network.version_id ?? "",
			series: {},
		})),
		http.get(
			"*/projects/:project/networks/:name/snapshot-weightings",
			async () => {
				state.weightingReads += 1;
				await state.weightingsRead;
				return state.weightingsReadFails
					? problemResponse(503, "storage-unavailable", "unreachable")
					: undefined;
			},
		),
		getGetNetworkSnapshotWeightingsMockHandler(() => ({
			version_id: state.weightingsVersion ?? state.network.version_id ?? "",
			weightings: state.weightings,
		})),
		http.put(
			"*/projects/:project/networks/:name/snapshot-weightings",
			({ request }) => {
				const ifMatch = request.headers.get("If-Match");
				state.ifMatches.push(ifMatch);
				return ifMatch === `"${state.network.version_id}"`
					? undefined
					: problemResponse(412, "precondition-failed", "stale");
			},
		),
		getWriteNetworkSnapshotWeightingsMockHandler(async ({ request }) => {
			const ifMatch = request.headers.get("If-Match");
			const body = (await request.json()) as Written;
			state.written.push({
				ifMatch,
				weightings: body.weightings,
				title: body.title,
			});
			state.weightings = Object.fromEntries(
				names.map((name) => [
					name,
					(body.weightings[name] as number[] | undefined) ??
						timesteps.map(() => 1),
				]),
			);
			state.network = { ...state.network, version_id: "v-8" };
			return version(8, "Set the snapshot weightings");
		}),
	);
	return state;
}

function hoursFrom(start: string, count: number, every = 1): string[] {
	const at = Date.parse(`${start}Z`);
	return Array.from({ length: count }, (_, index) =>
		new Date(at + index * every * 3_600_000)
			.toISOString()
			.slice(0, 19)
			.replace("T", " "),
	);
}

function timeAxis() {
	return within(screen.getByRole("region", { name: "Time axis" }));
}

async function openTimeAxis() {
	const rendered = await renderWithRouter({
		initialLocation: "/projects/Iberia%202035/networks/iberia-base",
	});
	await screen.findByRole("heading", { name: "Time axis" });
	return rendered;
}

// "Weightings" when every kind holds the same values, else the kind's own label.
async function shownWeighting(label: string): Promise<string> {
	const term = await timeAxis().findByText(label, { exact: true });
	return term.nextElementSibling?.textContent ?? "";
}

async function setWeightingForEverySnapshot(name: string, value: string) {
	await userEvent.click(
		await timeAxis().findByRole("button", { name: "Edit weightings…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Edit snapshot weightings",
	});
	const field = within(dialog).getByLabelText(name);
	await userEvent.clear(field);
	await userEvent.type(field, value);
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Set weightings" }),
	);
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

async function setWeightingsFromSpacing() {
	await userEvent.click(
		await timeAxis().findByRole("button", { name: "Weight by spacing" }),
	);
}

test("The time axis shows each snapshot weighting", async () => {
	// Arrange
	givenNetwork(hoursFrom("2013-01-01T00:00:00", 2920, 3), { weighting: 3 });

	// Act
	await openTimeAxis();

	// Assert
	expect(await shownWeighting("Weightings")).toBe("3 at every snapshot");
});

test("The modeller sets one weighting for every snapshot", async () => {
	// Arrange
	const state = givenNetwork(hoursFrom("2030-01-01T00:00:00", 4, 3));
	await openTimeAxis();
	expect(await shownWeighting("Weightings")).toBe("1 at every snapshot");

	// Act
	await setWeightingForEverySnapshot("Objective", "3");

	// Assert
	await waitFor(async () =>
		expect(await shownWeighting("Objective")).toBe("3 at every snapshot"),
	);
	expect(await shownWeighting("Generators")).toBe("1 at every snapshot");
	expect(await shownWeighting("Stores")).toBe("1 at every snapshot");
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			weightings: {
				objective: [3, 3, 3, 3],
				generators: [1, 1, 1, 1],
				stores: [1, 1, 1, 1],
			},
			title: "Set snapshot weightings",
		},
	]);
});

test("The modeller sets every weighting from the snapshot spacing", async () => {
	// Arrange
	const state = givenNetwork([
		"2030-01-01 00:00:00",
		"2030-01-01 01:00:00",
		"2030-01-01 03:00:00",
		"2030-01-01 06:00:00",
	]);
	await openTimeAxis();

	// Act
	await setWeightingsFromSpacing();

	// Assert
	await waitFor(async () =>
		expect(await shownWeighting("Weightings")).toBe("1 to 3, 3 values"),
	);
	expect(state.written).toEqual([
		{
			ifMatch: '"v-7"',
			weightings: {
				objective: [1, 2, 3, 3],
				generators: [1, 2, 3, 3],
				stores: [1, 2, 3, 3],
			},
			title: "Set snapshot weightings from spacing",
		},
	]);
});

test.each([
	[
		"Setting the weightings from the spacing needs dated snapshots",
		["a", "b", "c"],
		"The snapshots must be dates and times to set weightings from their spacing.",
	],
	[
		"Setting the weightings from the spacing needs snapshots in time order",
		["2030-01-01 03:00:00", "2030-01-01 01:00:00", "2030-01-01 06:00:00"],
		"The snapshots must be in increasing time order to set weightings from their spacing.",
	],
	[
		"Setting the weightings from the spacing needs 2 snapshots",
		["2030-01-01 00:00:00"],
		"The axis needs at least 2 snapshots to set weightings from their spacing.",
	],
])("%s", async (_, timesteps, message) => {
	// Arrange
	const state = givenNetwork(timesteps);
	await openTimeAxis();

	// Act
	await setWeightingsFromSpacing();

	// Assert
	expect(await timeAxis().findByText(message)).toBeInTheDocument();
	expect(state.written).toEqual([]);
});

test("A network whose framework declares no weightings shows none and offers no action", async () => {
	// Arrange
	const state = givenNetwork(hoursFrom("2030-01-01T00:00:00", 4), {
		framework: "Calliope",
	});

	// Act
	const { queryClient } = await openTimeAxis();

	// Assert
	await waitFor(() => expect(state.weightingReads).toBeGreaterThan(0));
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));
	expect(timeAxis().queryByText("Weightings")).toBeNull();
	expect(
		timeAxis().queryByRole("button", { name: "Edit weightings…" }),
	).toBeNull();
	expect(
		timeAxis().queryByRole("button", { name: "Weight by spacing" }),
	).toBeNull();
});

test.each([
	[
		"a refused write",
		problemResponse(
			503,
			"storage-unavailable",
			"The warehouse is unreachable.",
		),
		"The warehouse is unreachable.",
	],
	[
		"a stale version",
		problemResponse(412, "precondition-failed", "stale"),
		"iberia-base changed since it was shown. Try again.",
	],
])(
	"Weight by spacing toasts %s, not a time axis banner",
	async (_, refusal, message) => {
		// Arrange
		givenNetwork(hoursFrom("2030-01-01T00:00:00", 4));
		server.use(
			http.put(
				"*/projects/:project/networks/:name/snapshot-weightings",
				() => refusal,
			),
		);
		await openTimeAxis();

		// Act
		await setWeightingsFromSpacing();

		// Assert
		expect(await screen.findByText(message)).toBeInTheDocument();
		expect(timeAxis().queryByRole("alert")).toBeNull();
	},
);

test("After a stale-version refusal, Set in the same dialog is refused again, not written over the newer weightings", async () => {
	// Arrange
	const state = givenNetwork(hoursFrom("2030-01-01T00:00:00", 4, 3));
	const { queryClient } = await openTimeAxis();
	await userEvent.click(
		await timeAxis().findByRole("button", { name: "Edit weightings…" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Edit snapshot weightings",
	});
	const field = within(dialog).getByLabelText("Objective");
	await userEvent.clear(field);
	await userEvent.type(field, "3");
	state.network = { ...state.network, version_id: "v-8" };
	state.weightings = { ...state.weightings, objective: [5, 5, 5, 5] };
	const setButton = within(dialog).getByRole("button", {
		name: "Set weightings",
	});
	await userEvent.click(setButton);
	await waitFor(() => expect(state.ifMatches.length).toBeGreaterThan(0));
	await within(dialog).findByText(/changed since you opened this/);
	await waitFor(() => expect(queryClient.isFetching()).toBe(0));

	// Act
	await userEvent.click(setButton);

	// Assert
	await waitFor(() => expect(state.ifMatches).toHaveLength(2));
	await waitFor(() => expect(queryClient.isMutating()).toBe(0));
	expect(state.ifMatches).toEqual(['"v-7"', '"v-7"']);
	expect(state.written).toEqual([]);
});

test("Weight by spacing guards the network version whose snapshots it reads", async () => {
	// Arrange
	const state = givenNetwork(hoursFrom("2030-01-01T00:00:00", 4));
	state.weightingsVersion = "v-6";
	await openTimeAxis();

	// Act
	await setWeightingsFromSpacing();

	// Assert
	await waitFor(() => expect(state.ifMatches).toHaveLength(1));
	expect(state.ifMatches).toEqual(['"v-7"']);
});

test("Both actions stay off until Weight by spacing has refreshed the weightings", async () => {
	// Arrange
	const state = givenNetwork(hoursFrom("2030-01-01T00:00:00", 4));
	await openTimeAxis();
	await shownWeighting("Weightings");
	let release = () => {};
	state.weightingsRead = new Promise((resolve) => {
		release = resolve;
	});
	const reads = state.weightingReads;

	// Act
	await setWeightingsFromSpacing();

	// Assert
	await waitFor(() => expect(state.written).toHaveLength(1));
	await waitFor(() => expect(state.weightingReads).toBeGreaterThan(reads));
	expect(
		timeAxis().getByRole("button", { name: "Weight by spacing" }),
	).toBeDisabled();
	expect(
		timeAxis().getByRole("button", { name: "Edit weightings…" }),
	).toBeDisabled();
	release();
	await waitFor(() =>
		expect(
			timeAxis().getByRole("button", { name: "Weight by spacing" }),
		).toBeEnabled(),
	);
	expect(
		timeAxis().getByRole("button", { name: "Edit weightings…" }),
	).toBeEnabled();
});

test("A failed refresh keeps the shown weightings and their actions", async () => {
	// Arrange
	const state = givenNetwork(hoursFrom("2030-01-01T00:00:00", 4));
	const { queryClient } = await openTimeAxis();
	await shownWeighting("Weightings");
	state.weightingsReadFails = true;

	// Act
	await queryClient.refetchQueries();

	// Assert
	expect(await shownWeighting("Weightings")).toBe("1 at every snapshot");
	expect(
		timeAxis().getByRole("button", { name: "Weight by spacing" }),
	).toBeInTheDocument();
	expect(timeAxis().queryByText("Snapshot weightings unavailable.")).toBeNull();
});

test("Values that read the same count as one value", async () => {
	// Arrange
	givenNetwork(hoursFrom("2030-01-01T00:00:00", 4), {
		values: [1, 1.0000001, 1.0000002, 2],
	});

	// Act
	await openTimeAxis();

	// Assert
	expect(await shownWeighting("Weightings")).toBe("1 to 2, 2 values");
});

test("Values that all read the same are one value at every snapshot", async () => {
	// Arrange
	givenNetwork(hoursFrom("2030-01-01T00:00:00", 4), {
		values: [1, 1.0000001, 1.0000002, 1],
	});

	// Act
	await openTimeAxis();

	// Assert
	expect(await shownWeighting("Weightings")).toBe("1 at every snapshot");
});

test("Weightings that read as the step match the spacing", async () => {
	// Arrange
	givenNetwork(hoursFrom("2030-01-01T00:00:00", 4, 3), {
		weighting: 2.9999999999,
	});

	// Act
	await openTimeAxis();

	// Assert
	expect(await shownWeighting("Weightings")).toBe("3 at every snapshot");
	expect(
		timeAxis().queryByText("Weightings differ from the spacing."),
	).toBeNull();
});

test.each([
	["differ from", 1, true],
	["match", 3, false],
])(
	"Weightings that %s a 3-hourly spacing say so only when they differ",
	async (_, weighting, says) => {
		// Arrange
		givenNetwork(hoursFrom("2030-01-01T00:00:00", 4, 3), { weighting });

		// Act
		await openTimeAxis();
		await shownWeighting("Weightings");

		// Assert
		expect(
			timeAxis().queryByText("Weightings differ from the spacing.") !== null,
		).toBe(says);
	},
);
