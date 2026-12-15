import type {
	ComponentBody,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK } from "@/test/components";
import { renderWithRouter, screen, userEvent, waitFor } from "@/test/render";
import { startUserpilot } from "@/test/usage-events";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
];

const ROWS = [
	{ component_type: "Generator", name: "G1", bus: "Z1" },
] as ComponentBody[];

beforeEach(() => {
	localStorage.clear();
	arrange({ fields: { generators: FIELDS }, rows: { generators: ROWS } });
});

test("Changed pressed off is sent once it settles", async () => {
	// Arrange
	const track = startUserpilot();
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators?changed=true`,
	});
	const changed = await screen.findByRole("button", { name: "Changed · 0" });

	// Act
	await userEvent.click(changed);

	// Assert
	await screen.findByTestId(gridTestId.cell("G1", "name"));
	await waitFor(() =>
		expect(track).toHaveBeenCalledWith("changed_only_toggled", {
			grid: "components",
			on: "no",
		}),
	);
});
