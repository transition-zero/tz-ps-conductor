import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import { chosenFolder, directory, drop, fakeFile, textDrag } from "#/test/drop";
import {
	network,
	networkImport,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "#/test/render";
import { server } from "#/test/server";

// An import that has already ended, so no poll outlives the test.
const NOT_STARTED = networkImport("i-1", {
	status: "failed",
	failure_reason: "dispatch-error",
});

afterEach(() => {
	vi.useRealTimers();
});

function arrangeUploads(accepted: NetworkImport, ...reads: NetworkImport[]) {
	const sent: { name: string | null; fileName: string | null }[] = [];
	let read = 0;
	server.use(
		http.post("*/projects/:project/networks:import", async ({ request }) => {
			const body = await request.text();
			sent.push({
				name: new URL(request.url).searchParams.get("name"),
				fileName: /name="file"; filename="([^"]*)"/.exec(body)?.[1] ?? null,
			});
			return HttpResponse.json(accepted, { status: 202 });
		}),
		http.get("*/imports/:id", () => {
			const body = reads[Math.min(read, reads.length - 1)];
			read += 1;
			return HttpResponse.json(body);
		}),
	);
	return sent;
}

async function openDialog(listed = networkPage([])) {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworksMockHandler(listed),
	);
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await userEvent.click(
		(
			await screen.findAllByRole("button", { name: "New network" })
		)[0] as HTMLElement,
	);
	return screen.findByRole("dialog", { name: "New network" });
}

async function openLoadDialog(listed = networkPage([])) {
	const dialog = await openDialog(listed);
	await userEvent.click(
		within(dialog).getByRole("tab", { name: "Load a network" }),
	);
	return dialog;
}

function dropOn(target: HTMLElement, dataTransfer: object) {
	fireEvent.dragEnter(target, { dataTransfer });
	fireEvent.dragOver(target, { dataTransfer });
	fireEvent.drop(target, { dataTransfer });
}

test("a file dropped anywhere on the dialog fills the model file and the name", async () => {
	// Arrange
	const sent = arrangeUploads(NOT_STARTED);
	const dialog = await openLoadDialog(
		networkPage([network("Sandbox", "example_3")]),
	);

	// Act
	dropOn(
		within(dialog).getByRole("heading", { name: "New network" }),
		drop(fakeFile("example_3.nc")),
	);

	// Assert
	expect(within(dialog).getByText("example_3.nc")).toBeVisible();
	expect(
		within(dialog).getByRole("button", { name: "Network file Choose another" }),
	).toBeVisible();
	expect(within(dialog).getByLabelText("Name")).toHaveValue("example_3 2");

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Import network" }),
	);

	// Assert
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toEqual({ name: "example_3 2", fileName: "example_3.nc" });
});

test("a file dropped on New empty network changes the tab to Load a network", async () => {
	// Arrange
	const dialog = await openDialog();

	// Act
	dropOn(dialog, drop(fakeFile("example_3.nc")));

	// Assert
	expect(
		within(dialog).getByRole("tab", { name: "Load a network" }),
	).toHaveAttribute("aria-selected", "true");
	expect(within(dialog).getByText("example_3.nc")).toBeVisible();
	expect(within(dialog).getByLabelText("Name")).toHaveValue("example_3");
});

test("a dropped file that is not .nc is refused, and the name stays", async () => {
	// Arrange
	const dialog = await openLoadDialog();

	// Act
	dropOn(dialog, drop(fakeFile("notes.csv")));

	// Assert
	expect(
		await within(dialog).findByText("notes.csv is not a .nc file."),
	).toBeVisible();
	expect(
		within(dialog).getByLabelText("Network file", { selector: "input" }),
	).toHaveAttribute("aria-invalid", "true");
	expect(within(dialog).getByLabelText("Name")).toHaveValue("New network 1");
	for (const name of [/Choose file/, "Choose folder"]) {
		const button = within(dialog).getByRole("button", { name });
		expect(button).toHaveAccessibleDescription("notes.csv is not a .nc file.");
		expect(button).toHaveAttribute("aria-invalid", "true");
	}
});

test.each([
	{
		what: "a folder",
		data: () => drop(directory("scenarios", [fakeFile("a.nc")])),
	},
	{
		what: "two files",
		data: () => drop(fakeFile("a.nc"), fakeFile("b.nc")),
	},
])(
	"a drop of $what closes the dialog and opens the folder import for the same project",
	async ({ data }) => {
		// Arrange
		const dialog = await openDialog();

		// Act
		dropOn(dialog, data());

		// Assert
		const folder = await screen.findByRole("dialog", {
			name: "Import networks into Sandbox",
		});
		await waitFor(() => expect(dialog).not.toBeInTheDocument());
		expect(
			await within(folder).findByLabelText(
				/^Network name for (scenarios\/)?a\.nc$/,
			),
		).toHaveValue("a");
	},
);

test("Choose folder closes the dialog and opens the folder picker for the same project", async () => {
	// Arrange
	const dialog = await openLoadDialog();
	const picker = screen.getByLabelText("Folder to import");
	const opened = vi.fn();
	picker.addEventListener("click", opened);

	// Act
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Choose folder" }),
	);

	// Assert
	expect(opened).toHaveBeenCalledOnce();
	await waitFor(() => expect(dialog).not.toBeInTheDocument());

	// Act
	await userEvent.upload(
		picker,
		chosenFolder(directory("scenarios", [fakeFile("a.nc")])),
	);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "Import networks into Sandbox" }),
	).toBeInTheDocument();
});

test("a drop while the dialog submits changes nothing", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const sent = arrangeUploads(networkImport("i-1"), NOT_STARTED);
	const dialog = await openLoadDialog();
	dropOn(dialog, drop(fakeFile("example_3.nc")));
	await userEvent.click(
		within(dialog).getByRole("button", { name: "Import network" }),
	);
	await within(dialog).findByRole("button", { name: "Continue in background" });

	// Act
	dropOn(dialog, drop(fakeFile("other.nc")));

	// Assert
	expect(within(dialog).getByText("example_3.nc")).toBeVisible();
	expect(within(dialog).queryByText("other.nc")).not.toBeInTheDocument();
	expect(within(dialog).getByLabelText("Name")).toHaveValue("example_3");

	// Act
	await act(() => vi.advanceTimersByTimeAsync(2_000));

	// Assert
	expect(await within(dialog).findByRole("alert")).toHaveTextContent(
		"The server could not start the import. Try again.",
	);
	expect(sent).toHaveLength(1);
});

test("a file dragged over the dialog says Drop to load it until it leaves", async () => {
	// Arrange
	const dialog = await openLoadDialog();
	const name = within(dialog).getByLabelText("Name");
	const dataTransfer = drop(fakeFile("example_3.nc"));

	// Act
	fireEvent.dragEnter(dialog, { dataTransfer });
	fireEvent.dragEnter(name, { dataTransfer });
	fireEvent.dragLeave(dialog, { dataTransfer });

	// Assert
	expect(within(dialog).getByText("Drop to load it")).toBeVisible();

	// Act
	fireEvent.dragLeave(name, { dataTransfer });

	// Assert
	expect(within(dialog).queryByText("Drop to load it")).not.toBeInTheDocument();
});

test("a drag of text over the dialog is not taken for a file", async () => {
	// Arrange
	const dialog = await openLoadDialog();

	// Act
	fireEvent.dragEnter(dialog, { dataTransfer: textDrag() });
	fireEvent.dragOver(dialog, { dataTransfer: textDrag() });

	// Assert
	expect(within(dialog).queryByText("Drop to load it")).not.toBeInTheDocument();

	// Act
	fireEvent.drop(dialog, { dataTransfer: textDrag() });

	// Assert
	expect(dialog).toBeInTheDocument();
	expect(
		within(dialog).getByLabelText("Network file", { selector: "input" }),
	).toHaveAttribute("aria-invalid", "false");
});

test("a dialog closed during a drag opens again with Choose file", async () => {
	// Arrange
	const dialog = await openLoadDialog();
	fireEvent.dragEnter(dialog, { dataTransfer: drop(fakeFile("example_3.nc")) });
	await userEvent.keyboard("{Escape}");
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "New network" }),
		).not.toBeInTheDocument(),
	);

	// Act
	await userEvent.click(
		(
			await screen.findAllByRole("button", { name: "New network" })
		)[0] as HTMLElement,
	);
	const reopened = await screen.findByRole("dialog", {
		name: "New network",
	});
	await userEvent.click(
		within(reopened).getByRole("tab", { name: "Load a network" }),
	);

	// Assert
	expect(
		within(reopened).getByRole("button", { name: /Choose file$/ }),
	).toBeVisible();
	expect(
		within(reopened).queryByText("Drop to load it"),
	).not.toBeInTheDocument();
});

test("the model file's buttons are named by its label", async () => {
	// Arrange
	const dialog = await openLoadDialog();

	// Assert
	expect(
		within(dialog).getByRole("button", { name: "Network file Choose file" }),
	).toBeVisible();

	// Act
	await userEvent.upload(
		within(dialog).getByLabelText("Network file", { selector: "input" }),
		fakeFile("example_3.nc"),
	);

	// Assert
	expect(
		within(dialog).getByRole("button", { name: "Network file Choose another" }),
	).toBeVisible();
});
