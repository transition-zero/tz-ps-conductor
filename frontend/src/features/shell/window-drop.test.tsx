import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { expect, test, vi } from "vitest";
import { drop, fakeFile, textDrag } from "#/test/drop";
import { networkPage, project, projectPage } from "#/test/fixtures";
import {
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
} from "#/test/render";
import { server } from "#/test/server";
import type { FileDrop } from "#/ui/hooks/use-file-drop";

const taken = vi.hoisted(() => [] as FileDrop[]);

vi.mock("#/features/projects/projects-home", async (importOriginal) => {
	const original =
		await importOriginal<typeof import("#/features/projects/projects-home")>();
	const { useWindowDropHandler } = await import("./window-drop");
	function TableDrop() {
		useWindowDropHandler({
			label: "Drop .csv files to add rows",
			accept: [".csv"],
			onDrop: (dropped) => taken.push(dropped),
		});
		return null;
	}
	return {
		...original,
		ProjectsHome: () => (
			<>
				<original.ProjectsHome />
				<TableDrop />
			</>
		),
	};
});

function overlay() {
	return screen.queryByText(/^Drop .* files/);
}

function arrangeShell() {
	const posts: string[] = [];
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworksMockHandler(networkPage([])),
		http.post("*/projects/:project/networks:import", ({ request }) => {
			posts.push(request.url);
			return new HttpResponse(null, { status: 500 });
		}),
	);
	return posts;
}

test("a drag of files shows the overlay until it leaves the window", async () => {
	// Arrange
	arrangeShell();
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await screen.findByRole("heading", { name: "Sandbox" });
	const dataTransfer = drop(fakeFile("example_3.nc"));
	const heading = screen.getByRole("heading", { name: "Sandbox" });

	// Act
	fireEvent.dragEnter(document.body, { dataTransfer });
	fireEvent.dragEnter(heading, { dataTransfer });
	fireEvent.dragLeave(document.body, { dataTransfer });

	// Assert
	expect(overlay()).toHaveTextContent(
		"Drop network files or a folder to import them as new networks in Sandbox",
	);

	// Act
	fireEvent.dragLeave(heading, { dataTransfer });

	// Assert
	expect(overlay()).not.toBeInTheDocument();
});

test("a drag of text shows no overlay", async () => {
	// Arrange
	arrangeShell();
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await screen.findByRole("heading", { name: "Sandbox" });

	// Act
	fireEvent.dragEnter(document.body, { dataTransfer: textDrag() });
	const cancelled = !fireEvent.dragOver(document.body, {
		dataTransfer: textDrag(),
	});

	// Assert
	expect(overlay()).not.toBeInTheDocument();
	expect(cancelled).toBe(false);
});

test("a drop of files that misses every target is cancelled, even under a dialog", async () => {
	// Arrange
	arrangeShell();
	await renderWithRouter({ initialLocation: "/projects/Sandbox" });
	await userEvent.click(
		(
			await screen.findAllByRole("button", { name: "New network" })
		)[0] as HTMLElement,
	);
	await screen.findByRole("dialog", { name: "New network" });
	const dataTransfer = drop(fakeFile("example_3.nc"));

	// Act
	fireEvent.dragEnter(document.body, { dataTransfer });
	const overCancelled = !fireEvent.dragOver(document.body, { dataTransfer });
	const dropCancelled = !fireEvent.drop(document.body, { dataTransfer });

	// Assert
	expect(overlay()).not.toBeInTheDocument();
	expect(overCancelled).toBe(true);
	expect(dropCancelled).toBe(true);
});

test("a handler a page registers takes the drop in place of the default, and the overlay shows its label", async () => {
	// Arrange
	taken.length = 0;
	const posts = arrangeShell();
	await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByRole("heading", { name: "Projects" });
	const dataTransfer = drop(fakeFile("rows.csv"));

	// Act
	fireEvent.dragEnter(document.body, { dataTransfer });

	// Assert
	expect(overlay()).toHaveTextContent("Drop .csv files to add rows");

	// Act
	fireEvent.drop(document.body, { dataTransfer });

	// Assert
	await waitFor(() => expect(taken).toHaveLength(1));
	expect(taken[0]?.files.map((file) => file.name)).toEqual(["rows.csv"]);
	expect(overlay()).not.toBeInTheDocument();
	expect(posts).toEqual([]);
});

test("a drop of one file the handler does not accept is refused with a toast", async () => {
	// Arrange
	taken.length = 0;
	arrangeShell();
	await renderWithRouter({ initialLocation: "/projects" });
	await screen.findByRole("heading", { name: "Projects" });
	const dataTransfer = drop(fakeFile("model.nc"));

	// Act
	fireEvent.dragEnter(document.body, { dataTransfer });
	fireEvent.drop(document.body, { dataTransfer });

	// Assert
	expect(
		await screen.findByText("Could not import model.nc."),
	).toBeInTheDocument();
	expect(screen.getByText("It is not a .csv file.")).toBeInTheDocument();
	expect(taken).toEqual([]);
});
