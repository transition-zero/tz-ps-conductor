import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import type { NetworkUpdate } from "@tz-ps-composer/sdk/generated/model/networkUpdate";
import {
	getDeleteNetworkMockHandler,
	getGetNetworkResponseMock,
	getListAllNetworksMockHandler,
	getUpdateNetworkMockHandler,
} from "@tz-ps-composer/sdk/generated/networks/networks.msw";
import {
	getGetProjectResponseMock,
	getListProjectsMockHandler,
} from "@tz-ps-composer/sdk/generated/projects/projects.msw";
import { getListRunsMockHandler } from "@tz-ps-composer/sdk/generated/runs/runs.msw";
import { HttpResponse, http } from "msw";
import { beforeEach, expect, test } from "vitest";
import {
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";

function page<T>(items: T[]) {
	return { items, total: items.length, limit: items.length, offset: 0 };
}

function network(name: string): NetworkSummary {
	return {
		project: "gb",
		name,
		framework: "PyPSA",
		created_at: "2026-11-01T00:00:00Z",
		updated_at: "2026-11-01T00:00:00Z",
		version_id: "v1",
		status: "not_run",
		unfinished_run_status: null,
		component_counts: {},
		snapshot_count: 24,
	};
}

let networks: NetworkSummary[];

beforeEach(() => {
	networks = [network("base")];
	server.use(
		getListRunsMockHandler(page([])),
		getListProjectsMockHandler(
			page([getGetProjectResponseMock({ name: "gb", network_count: 1 })]),
		),
		getListAllNetworksMockHandler(() => page(networks)),
	);
});

async function openItem(item: string) {
	await renderWithRouter({ initialLocation: "/" });
	const section = within(
		await screen.findByRole("region", { name: "Networks" }),
	);
	await userEvent.click(
		await section.findByRole("button", { name: "Actions for base" }),
	);
	await userEvent.click(await screen.findByRole("menuitem", { name: item }));
	return section;
}

test("renaming a network updates its row and says so", async () => {
	// Arrange
	let sent: { project: string; name: string; data: NetworkUpdate } | undefined;
	server.use(
		getUpdateNetworkMockHandler(async ({ request, params }) => {
			sent = {
				project: params.project,
				name: params.name,
				data: await request.json(),
			};
			networks = [network("base 2030")];
			return getGetNetworkResponseMock({ name: "base 2030" });
		}),
	);
	const section = await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const name = dialog.getByLabelText("Name");
	expect(name).toHaveValue("base");
	expect(dialog.getByRole("button", { name: "Rename" })).toBeDisabled();

	// Act
	await userEvent.clear(name);
	await userEvent.type(name, "base 2030{Enter}");

	// Assert
	expect(await section.findByRole("link", { name: "base 2030" })).toBeVisible();
	expect(sent).toEqual({
		project: "gb",
		name: "base",
		data: { name: "base 2030" },
	});
	expect(screen.getByText("Renamed to base 2030")).toBeVisible();
	expect(screen.queryByRole("dialog", { name: "Rename network" })).toBeNull();
});

test("renaming to a taken name shows the server's refusal on the field and keeps what was typed", async () => {
	// Arrange
	server.use(
		http.patch("*/projects/gb/networks/base", () =>
			HttpResponse.json(
				{ status: 409, detail: "gb already has a network named solved." },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await openItem("Rename…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Rename network" }),
	);
	const name = dialog.getByLabelText("Name");
	await userEvent.clear(name);
	await userEvent.type(name, "solved");

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Rename" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"gb already has a network named solved.",
	);
	expect(name).toBeInvalid();
	expect(name).toHaveAccessibleDescription(
		"gb already has a network named solved.",
	);
	expect(name).toHaveValue("solved");
});

test("deleting a network asks once, removes its row and says so", async () => {
	// Arrange
	let deleted: unknown;
	server.use(
		getDeleteNetworkMockHandler(({ params }) => {
			deleted = { project: params.project, name: params.name };
			networks = [];
		}),
	);
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);
	expect(
		dialog.getByText(
			"This cannot be undone. The network and all its versions are removed.",
		),
	).toBeVisible();

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Networks" })).toBeNull(),
	);
	expect(deleted).toEqual({ project: "gb", name: "base" });
	expect(screen.getByText("Deleted base")).toBeVisible();
});

test("a refused delete shows the server's detail and keeps the dialog", async () => {
	// Arrange
	server.use(
		http.delete("*/projects/gb/networks/base", () =>
			HttpResponse.json(
				{ status: 409, detail: "A run is solving base." },
				{
					status: 409,
					headers: { "content-type": "application/problem+json" },
				},
			),
		),
	);
	await openItem("Delete…");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Delete base?" }),
	);

	// Act
	await userEvent.click(dialog.getByRole("button", { name: "Delete" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"A run is solving base.",
	);
});

test("Make a copy is in the menu, not yet available", async () => {
	// Act
	await renderWithRouter({ initialLocation: "/" });
	await userEvent.click(
		await screen.findByRole("button", { name: "Actions for base" }),
	);

	// Assert
	expect(
		await screen.findByRole("menuitem", { name: "Make a copy…" }),
	).toHaveAttribute("aria-disabled", "true");
});
