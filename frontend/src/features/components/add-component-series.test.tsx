import { act } from "@testing-library/react";
import { getGetNetworkMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { afterEach, expect, test } from "vitest";
import { readDraftRecord } from "#/features/components/draft/store";
import { network } from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { screen, userEvent, waitFor, within } from "#/test/render";
import { arrangeSeries, LABELS, serveSeries } from "#/test/series";
import { server } from "#/test/server";

afterEach(() => {
	server.events.removeAllListeners("request:start");
});

function writesSent() {
	const writes: string[] = [];
	server.events.on("request:start", ({ request }) => {
		if (request.method !== "GET") {
			writes.push(`${request.method} ${new URL(request.url).pathname}`);
		}
	});
	return writes;
}

function heldValues(attribute: string, component: string) {
	const values = readDraftRecord("Iberia 2035", "iberia-base")?.values
		?.generators?.[attribute]?.[component];
	return values === undefined ? undefined : Array.from(values);
}

const createdNames = () =>
	readDraftRecord("Iberia 2035", "iberia-base")?.entries.map(
		(entry) => entry.name,
	);

async function openAddSheet() {
	const { queryClient } = await renderComponentGrid();
	await userEvent.click(
		await screen.findByRole("button", { name: "Add generator" }),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: "Add generator" }),
	);
	return Object.assign(sheet, { queryClient });
}

async function loadCsv(sheet: ReturnType<typeof within>, field: string) {
	await userEvent.click(
		sheet.getByRole("button", { name: `Add series for ${field}` }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Load from CSV…" }),
	);
	const load = within(
		await screen.findByRole("dialog", { name: /^Load p_max_pu for / }),
	);
	await userEvent.upload(
		load.getByLabelText("File", { selector: "input" }),
		new File(["p_max_pu\n0.2\n0.4\n0.6\n"], "profile.csv", {
			type: "text/csv",
		}),
	);
	await act(async () => {});
	await userEvent.click(
		await load.findByRole("button", { name: "Load 3 values" }),
	);
}

test("a series loaded in the Add sheet is held there, then added to the draft with the component", async () => {
	// Arrange
	arrangeSeries();
	const writes = writesSent();
	const sheet = await openAddSheet();
	await userEvent.type(sheet.getByRole("textbox", { name: "Bus" }), "ES1");
	await loadCsv(sheet, "P Max Pu");
	await waitFor(() =>
		expect(sheet.getByText("Series of 3 values")).toBeInTheDocument(),
	);
	expect(sheet.queryByRole("textbox", { name: "P Max Pu" })).toBeNull();
	expect(heldValues("p_max_pu", "New generator 1")).toBeUndefined();
	expect(screen.queryByText(/into the draft/)).toBeNull();

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(() =>
		expect(heldValues("p_max_pu", "New generator 1")).toEqual([0.2, 0.4, 0.6]),
	);
	expect(createdNames()).toEqual(["New generator 1"]);
	expect(writes).toEqual([]);
});

test("a series held for several names goes to each of them", async () => {
	// Arrange
	arrangeSeries();
	const sheet = await openAddSheet();
	await userEvent.type(sheet.getByRole("textbox", { name: "Bus" }), "ES1");
	await userEvent.click(
		sheet.getByRole("button", { name: "Add another name" }),
	);
	await loadCsv(sheet, "P Max Pu");
	await sheet.findByText("Series of 3 values");

	// Act
	await userEvent.click(
		sheet.getByRole("button", { name: "Add 2 generators to draft" }),
	);

	// Assert
	await waitFor(() =>
		expect(heldValues("p_max_pu", "New generator 2")).toEqual([0.2, 0.4, 0.6]),
	);
	expect(heldValues("p_max_pu", "New generator 1")).toEqual([0.2, 0.4, 0.6]);
});

test("Remove series gives the field its single value back, and adds no series", async () => {
	// Arrange
	arrangeSeries();
	const sheet = await openAddSheet();
	await userEvent.type(sheet.getByRole("textbox", { name: "Bus" }), "ES1");
	await loadCsv(sheet, "P Max Pu");
	await sheet.findByText("Series of 3 values");

	// Act
	await userEvent.click(
		sheet.getByRole("button", { name: "Remove series for P Max Pu" }),
	);
	const input = sheet.queryByRole("textbox", { name: "P Max Pu" });
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	expect(input).not.toBeNull();
	await waitFor(() => expect(createdNames()).toEqual(["New generator 1"]));
	expect(heldValues("p_max_pu", "New generator 1")).toBeUndefined();
});

test("a series copied from another component is held in the Add sheet", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const sheet = await openAddSheet();
	await userEvent.type(sheet.getByRole("textbox", { name: "Bus" }), "ES1");
	await userEvent.click(
		sheet.getByRole("button", { name: "Add series for P Max Pu" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Copy from another series…" }),
	);
	const copy = within(
		await screen.findByRole("dialog", { name: "Copy from another series" }),
	);
	const into = copy.getByRole("button", { name: "Copy" });
	await waitFor(() => expect(into).toBeEnabled());
	await userEvent.click(into);
	await sheet.findByText("Series of 3 values");

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(() =>
		expect(heldValues("p_max_pu", "New generator 1")).toEqual([0.5, 0.6, 0.7]),
	);
});

test("a held series keeps the timesteps it was fitted to when the network's change before Add to draft", async () => {
	// Arrange
	arrangeSeries();
	const sheet = await openAddSheet();
	await userEvent.type(sheet.getByRole("textbox", { name: "Bus" }), "ES1");
	await loadCsv(sheet, "P Max Pu");
	await sheet.findByText("Series of 3 values");
	server.use(
		getGetNetworkMockHandler(
			network("Iberia 2035", "iberia-base", {
				version_id: "v-7",
				timesteps: [...LABELS, "2030-01-01T03:00"],
			}),
		),
	);
	await act(() => sheet.queryClient.invalidateQueries());

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Add to draft" }));

	// Assert
	await waitFor(() =>
		expect(
			readDraftRecord("Iberia 2035", "iberia-base")?.seriesBaseAxis,
		).toEqual({
			count: 3,
			first: LABELS[0],
			last: LABELS[2],
		}),
	);
});
