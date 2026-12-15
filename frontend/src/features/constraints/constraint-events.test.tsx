import type { ConstraintCheckRequest } from "@tz-ps-conductor/sdk/generated/model";
import {
	getCheckNetworkConstraintsMockHandler,
	getPreviewNetworkExpressionMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { getGetFrameworkConstraintVocabularyMockHandler } from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, NETWORK } from "@/test/components";
import { checkboxOf } from "@/test/grid-rows";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const WIND = {
	name: "wind_share",
	expression: 'sum(Generator[carrier="wind"].p) >= 0.4 * sum(Load.p_set)',
	description: "At least 40% of demand from wind",
};

// Past the settle time, after which a burst of edits is sent.
const SETTLED = { timeout: 3000 };

beforeEach(() => {
	arrange({ supportsConstraints: true, constraints: [WIND] });
	server.use(
		getGetFrameworkConstraintVocabularyMockHandler({
			quantities: [],
			filter_keys: [],
			measure_keys: [],
		}),
		getCheckNetworkConstraintsMockHandler(async ({ request }) => {
			const body = (await request.json()) as ConstraintCheckRequest;
			return {
				constraints: body.constraints.map(({ name }) => ({
					name,
					problems: [],
					quantities: [],
				})),
			};
		}),
		getPreviewNetworkExpressionMockHandler({
			version_id: "v7",
			timesteps: [],
			matched: 0,
			components: [],
			value: null,
			problem: null,
		}),
	);
});

async function open() {
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/custom_constraints`,
	});
	await screen.findByTestId(gridTestId.cell("wind_share", "name"));
}

test("a row added with Add sends custom_constraints_added, not components_added", async () => {
	// Arrange
	const track = startUserpilot();
	await open();

	// Act
	await userEvent.click(
		screen.getByRole("button", { name: "Add custom constraint" }),
	);

	// Assert
	await waitFor(
		() =>
			expect(track).toHaveBeenCalledWith("custom_constraints_added", {
				via: "row",
				count: 1,
			}),
		SETTLED,
	);
	expect(
		track.mock.calls.filter(([name]) => name === "components_added"),
	).toEqual([]);
});

test("a constraint added in the panel sends custom_constraints_added from the panel", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	await userEvent.click(
		screen.getByRole("button", { name: "More ways to add custom constraints" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Add in a panel…" }),
	);
	const panel = within(screen.getByRole("form"));
	const name = panel.getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "coal_out");
	fireEvent.change(panel.getByRole("textbox", { name: "expression" }), {
		target: { value: 'sum(Generator[carrier="coal"].p) == 0' },
	});
	const add = panel.getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await userEvent.click(add);

	// Assert
	await waitFor(
		() =>
			expect(track).toHaveBeenCalledWith("custom_constraints_added", {
				via: "panel",
				count: 1,
			}),
		SETTLED,
	);
});

test("a name typed in the grid sends custom_constraints_renamed, not components_renamed", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	await userEvent.dblClick(
		screen.getByTestId(gridTestId.cell("wind_share", "name")),
	);
	const name = await screen.findByRole("textbox", { name: "Name" });
	await userEvent.clear(name);

	// Act
	await userEvent.type(name, "wind_floor{Enter}");

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull(),
	);
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("custom_constraints_renamed"),
	);
	expect(
		track.mock.calls.filter(([event]) => event === "components_renamed"),
	).toEqual([]);
});

test("a duplicated constraint is sent as a duplicate", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	await userEvent.pointer({
		keys: "[MouseRight]",
		target: screen.getByTestId(gridTestId.cell("wind_share", "name")),
	});
	await userEvent.click(
		within(await screen.findByRole("menu")).getByRole("menuitem", {
			name: "Duplicate…",
		}),
	);
	const add = within(screen.getByRole("form")).getByRole("button", {
		name: "Add to draft",
	});
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await userEvent.click(add);

	// Assert
	await waitFor(
		() =>
			expect(track).toHaveBeenCalledWith("custom_constraints_added", {
				via: "duplicate",
				count: 1,
			}),
		SETTLED,
	);
});

test("a deleted constraint sends custom_constraints_removed, not components_removed", async () => {
	// Arrange
	const track = startUserpilot();
	await open();
	await userEvent.click(checkboxOf("wind_share"));

	// Act
	await userEvent.click(
		within(screen.getByRole("toolbar", { name: "Selected" })).getByRole(
			"button",
			{ name: "Delete" },
		),
	);

	// Assert
	await waitFor(
		() =>
			expect(track).toHaveBeenCalledWith("custom_constraints_removed", {
				count: 1,
			}),
		SETTLED,
	);
	expect(
		track.mock.calls.filter(([name]) => name === "components_removed"),
	).toEqual([]);
});
