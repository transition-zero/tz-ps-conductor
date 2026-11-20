import type {
	ComponentBody,
	ComponentOutputs,
	NetworkVersion,
} from "@tz-ps-conductor/sdk/generated/model";
import { beforeEach, expect, test } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { arrange, field, NETWORK } from "@/test/components";
import { renderWithRouter, screen } from "@/test/render";

const FIELDS = [
	field("p_nom", { group: "capacity", unit: "MW", rank: 1 }),
	field("p_nom_opt", {
		group: "capacity",
		unit: "MW",
		rank: 1,
		pairedInput: "p_nom",
	}),
];

const ROWS = [
	{ component_type: "Generator", name: "Z1 wind", p_nom: 1200 },
] as ComponentBody[];

function version(
	version_id: string,
	version_number: number,
	status: NetworkVersion["status"],
): NetworkVersion {
	return {
		version_id,
		version_number,
		title: `Edit ${version_number}`,
		created_at: "2026-11-01T09:30:00Z",
		parent_version_id: null,
		status,
	};
}

async function open({
	outputs,
	versions,
}: {
	outputs?: ComponentOutputs;
	versions: NetworkVersion[];
}) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: ROWS },
		versions,
		...(outputs && { outputs: { generators: outputs } }),
	});
	await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(
		gridTestId.cell("Z1 wind", "name"),
		{},
		{ timeout: 5000 },
	);
}

beforeEach(() => {
	localStorage.clear();
});

test("a version no solve wrote names the last version solved and links to it", async () => {
	// Act
	await open({
		versions: [
			version("v4", 4, "succeeded"),
			version("v5", 5, "succeeded"),
			version("v6", 6, "failed"),
			version("v7", 7, "not_run"),
		],
	});

	// Assert
	expect(
		await screen.findByText(
			"Results are for v5, the last version solved. v7 has not been solved.",
		),
	).toBeVisible();
	expect(screen.getByRole("link", { name: "Open v5" })).toHaveAttribute(
		"href",
		`${NETWORK}/versions/v5/components/generators`,
	);
});

test("a version that holds a solve shows no banner, whatever the list of versions says", async () => {
	// Act
	await open({
		outputs: {
			status: "succeeded",
			values: { "Z1 wind": { p_nom_opt: 1300 } },
			series: {},
		},
		versions: [version("v5", 5, "succeeded"), version("v7", 7, "not_run")],
	});

	// Assert
	expect(screen.getByRole("switch", { name: "Results" })).toBeChecked();
	expect(screen.queryByText(/^Results are for/)).toBeNull();
});

test("a network never solved shows no banner", async () => {
	// Act
	await open({
		versions: [version("v6", 6, "failed"), version("v7", 7, "not_run")],
	});

	// Assert
	expect(screen.getByRole("switch", { name: "Results" })).toBeVisible();
	expect(screen.queryByText(/^Results are for/)).toBeNull();
});
