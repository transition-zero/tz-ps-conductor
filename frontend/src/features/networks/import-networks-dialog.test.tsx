import { getGetCapabilitiesMockHandler } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities.msw";
import type { NetworkImport } from "@tz-ps-conductor/sdk/generated/model/networkImport";
import { getListNetworksMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "@tz-ps-conductor/sdk/generated/projects/projects.msw";
import { HttpResponse, http } from "msw";
import { afterEach, expect, test, vi } from "vitest";
import {
	chosenFolder,
	directory,
	drop,
	droppedEntries,
	type FakeDirectory,
	fakeFile,
	unreadableFile,
} from "#/test/drop";
import { tree } from "#/test/explorer";
import {
	capabilitiesWithFormats,
	fileFormat,
	network,
	networkImport,
	networkPage,
	project,
	projectPage,
} from "#/test/fixtures";
import { problemResponse } from "#/test/problem";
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
import { openImportNetworks } from "./import-networks-opener";

const PYPSA_NETCDF = fileFormat("pypsa-netcdf");
const CALLIOPE_NETCDF = fileFormat("calliope-netcdf", {
	framework: "Calliope",
	title: "Calliope NetCDF",
});
const PYPSA_HDF5 = fileFormat("pypsa-hdf5", {
	title: "PyPSA HDF5",
	file_extension: ".h5",
});

afterEach(() => {
	vi.useRealTimers();
});

async function openShell(listed = networkPage([])) {
	server.use(
		getListProjectsMockHandler(
			projectPage([project("_unassigned"), project("Sandbox")]),
		),
		getGetProjectMockHandler(project("Sandbox")),
		getListNetworksMockHandler(listed),
	);
	const rendered = await renderWithRouter({
		initialLocation: "/projects/Sandbox",
	});
	await screen.findAllByRole("heading");
	return rendered;
}

async function chooseFolderFromTheTree() {
	await userEvent.click(
		await tree().findByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import network" }),
	);
	await userEvent.click(
		within(await screen.findByRole("dialog")).getByRole("button", {
			name: "Choose folder",
		}),
	);
}

async function importFolder(folder: FakeDirectory, listed = networkPage([])) {
	const rendered = await openShell(listed);
	await chooseFolderFromTheTree();
	await userEvent.upload(
		screen.getByLabelText("Folder to import"),
		chosenFolder(folder),
	);
	await screen.findByRole("dialog", { name: "Import networks into Sandbox" });
	return rendered;
}

function dialog() {
	return within(screen.getByRole("dialog"));
}

function nameOf(path: string) {
	return dialog().getByLabelText(`Network name for ${path}`);
}

function box(path: string) {
	return dialog().getByRole("checkbox", { name: path });
}

function importButton() {
	return dialog().getByRole("button", { name: /^Import \d+ networks?$/ });
}

test("a folder with .nc files at three depths lists each under its folders, named by its path below the folder", async () => {
	// Arrange
	const folder = directory("scenarios", [
		directory("2030", [
			directory("regions", [fakeFile("north.nc")]),
			fakeFile("high_demand.nc"),
		]),
		fakeFile("base.nc"),
	]);

	// Act
	await importFolder(folder);

	// Assert
	expect(
		dialog()
			.getAllByRole("checkbox")
			.map((checkbox) => checkbox.getAttribute("aria-label")),
	).toEqual([
		"Select all",
		"scenarios/",
		"scenarios/base.nc",
		"scenarios/2030/",
		"scenarios/2030/high_demand.nc",
		"scenarios/2030/regions/",
		"scenarios/2030/regions/north.nc",
	]);
	const in2030 = within(
		dialog().getByRole("list", { name: "scenarios/2030/" }),
	);
	expect(
		in2030.getByLabelText("Network name for scenarios/2030/regions/north.nc"),
	).toHaveValue("2030 - regions - north");
	expect(nameOf("scenarios/2030/high_demand.nc")).toHaveValue(
		"2030 - high_demand",
	);
	expect(nameOf("scenarios/base.nc")).toHaveValue("base");
	expect(importButton()).toHaveAccessibleName("Import 3 networks");
});

test("a dropped folder of more than 100 entries lists every .nc file", async () => {
	// Arrange
	await openShell();
	const files = Array.from({ length: 105 }, (_, n) =>
		fakeFile(`case_${String(n).padStart(3, "0")}.nc`),
	);

	// Act
	act(() =>
		openImportNetworks("Sandbox", {
			kind: "dropped",
			entries: droppedEntries(directory("cases", files)),
		}),
	);

	// Assert
	expect(
		await screen.findByLabelText("Network name for cases/case_104.nc"),
	).toHaveValue("case_104");
	expect(dialog().getAllByLabelText(/^Network name for /)).toHaveLength(105);
});

test("a drop of two folders keeps each top folder's name", async () => {
	// Arrange
	await openShell();

	// Act
	act(() =>
		openImportNetworks("Sandbox", {
			kind: "dropped",
			entries: droppedEntries(
				directory("a", [fakeFile("x.nc")]),
				directory("b", [fakeFile("x.nc")]),
			),
		}),
	);

	// Assert
	expect(await screen.findByLabelText("Network name for a/x.nc")).toHaveValue(
		"a - x",
	);
	expect(nameOf("b/x.nc")).toHaveValue("b - x");
});

test("a drag over the dialog does not read the dropped folder again", async () => {
	// Arrange
	await openShell();
	const entries = droppedEntries(directory("cases", [fakeFile("one.nc")]));
	const folder = entries[0] as FileSystemDirectoryEntry;
	const reads = vi.spyOn(folder, "createReader");
	act(() => openImportNetworks("Sandbox", { kind: "dropped", entries }));
	expect(
		await screen.findByLabelText("Network name for cases/one.nc"),
	).toHaveValue("one");
	expect(reads).toHaveBeenCalledTimes(1);

	// Act
	const target = screen.getByRole("dialog");
	const dragged = drop(fakeFile("two.nc"));
	fireEvent.dragEnter(target, { dataTransfer: dragged });
	fireEvent.dragLeave(target, { dataTransfer: dragged });
	await act(async () => {
		await Promise.resolve();
	});

	// Assert
	expect(reads).toHaveBeenCalledTimes(1);
});

function dropOnDialog(dataTransfer: object) {
	const target = screen.getByRole("dialog");
	fireEvent.dragEnter(target, { dataTransfer });
	fireEvent.dragOver(target, { dataTransfer });
	fireEvent.drop(target, { dataTransfer });
}

test("a drop on the review list adds new files and skips a file already listed at the same path", async () => {
	// Arrange
	await importFolder(directory("scenarios", [fakeFile("a.nc")]));
	await userEvent.clear(nameOf("scenarios/a.nc"));
	await userEvent.type(nameOf("scenarios/a.nc"), "kept");

	// Act
	dropOnDialog(
		drop(
			directory("scenarios", [
				fakeFile("a.nc"),
				fakeFile("b.nc"),
				fakeFile("notes.csv"),
			]),
		),
	);

	// Assert
	expect(
		await dialog().findByLabelText("Network name for scenarios/b.nc"),
	).toHaveValue("b");
	expect(dialog().getAllByLabelText(/^Network name for /)).toHaveLength(2);
	expect(nameOf("scenarios/a.nc")).toHaveValue("kept");
	expect(box("scenarios/b.nc")).toBeChecked();
	expect(importButton()).toHaveAccessibleName("Import 2 networks");
	expect(
		dialog().getByText("1 other file left out: 1 .csv."),
	).toBeInTheDocument();
});

test("a file dropped on the review list under a name a listed file holds gets the next free name", async () => {
	// Arrange
	await importFolder(directory("scenarios", [fakeFile("a.nc")]));

	// Act
	dropOnDialog(drop(directory("more", [fakeFile("a.nc")])));

	// Assert
	expect(
		await dialog().findByLabelText("Network name for more/a.nc"),
	).toHaveValue("a 2");
	expect(
		dialog().getByText("a is taken by another file. a 2 is free."),
	).toBeInTheDocument();
	expect(nameOf("scenarios/a.nc")).toHaveValue("a");
});

test("two drops on the review list read at once both add their files, selected and named free over each other", async () => {
	// Arrange
	await importFolder(directory("scenarios", [fakeFile("a.nc")]));

	// Act
	dropOnDialog(
		drop(directory("more", [fakeFile("a.nc"), fakeFile("notes.csv")])),
	);
	dropOnDialog(
		drop(directory("other", [fakeFile("a.nc"), fakeFile("loads.txt")])),
	);

	// Assert
	await waitFor(() =>
		expect(dialog().getAllByLabelText(/^Network name for /)).toHaveLength(3),
	);
	expect(
		[nameOf("more/a.nc"), nameOf("other/a.nc")]
			.map((input) => (input as HTMLInputElement).value)
			.sort(),
	).toEqual(["a 2", "a 3"]);
	expect(box("more/a.nc")).toBeChecked();
	expect(box("other/a.nc")).toBeChecked();
	expect(importButton()).toHaveAccessibleName("Import 3 networks");
	expect(
		dialog().getByText("2 other files left out: 1 .csv, 1 .txt."),
	).toBeInTheDocument();
});

test("Import waits for a drop on the review list to be read", async () => {
	// Arrange
	await importFolder(directory("scenarios", [fakeFile("a.nc")]));
	const held = fakeFile("b.nc");
	let release = () => {};
	const transfer = drop(held);
	const [item] = transfer.items;
	if (item !== undefined) {
		item.webkitGetAsEntry = () =>
			({
				isFile: true,
				isDirectory: false,
				name: held.name,
				fullPath: `/${held.name}`,
				file: (success: (file: File) => void) => {
					release = () => success(held);
				},
			}) as unknown as FileSystemEntry;
	}

	// Act
	dropOnDialog(transfer);

	// Assert
	await waitFor(() => expect(importButton()).toBeDisabled());
	act(() => release());
	await waitFor(() =>
		expect(importButton()).toHaveAccessibleName("Import 2 networks"),
	);
	expect(importButton()).toBeEnabled();
});

test("a dropped folder that cannot be read says why and offers another folder", async () => {
	// Arrange
	await openShell();

	// Act
	act(() =>
		openImportNetworks("Sandbox", {
			kind: "dropped",
			entries: droppedEntries(directory("cases", [unreadableFile("a.nc")])),
		}),
	);

	// Assert
	const alert = await dialog().findByRole("alert");
	expect(alert).toHaveTextContent("Could not read cases/.");
	expect(alert).toHaveTextContent("A requested file could not be found.");
	expect(dialog().queryByText(/^Reading/)).not.toBeInTheDocument();
	expect(
		dialog().getByRole("button", { name: "Choose another folder" }),
	).toBeEnabled();
	expect(dialog().getByRole("button", { name: "Cancel" })).toBeEnabled();
});

test("a drop on the review list that cannot be read says so in a toast, and the list stays", async () => {
	// Arrange
	await importFolder(directory("scenarios", [fakeFile("a.nc")]));

	// Act
	dropOnDialog(drop(directory("more", [unreadableFile("b.nc")])));

	// Assert
	expect(
		await screen.findByText(
			"Could not read the dropped files. A requested file could not be found.",
		),
	).toBeInTheDocument();
	expect(dialog().getAllByLabelText(/^Network name for /)).toHaveLength(1);
	expect(importButton()).toHaveAccessibleName("Import 1 network");
	expect(importButton()).toBeEnabled();
});

test(".csv files and paths that start with a dot are left out and counted by extension", async () => {
	// Arrange
	const folder = directory("scenarios", [
		fakeFile("base.nc"),
		fakeFile("notes.csv"),
		fakeFile("loads.csv"),
		fakeFile(".DS_Store"),
		directory(".git", [fakeFile("HEAD")]),
		directory(".ipynb_checkpoints", [fakeFile("base-checkpoint.nc")]),
	]);
	await importFolder(folder);

	// Act
	await userEvent.click(dialog().getByRole("button", { name: "Show" }));

	// Assert
	expect(
		dialog().getByText("5 other files left out: 3 hidden, 2 .csv."),
	).toBeInTheDocument();
	expect(
		dialog().getByText("scenarios/.ipynb_checkpoints/base-checkpoint.nc"),
	).toBeInTheDocument();
	expect(dialog().getByText("scenarios/notes.csv")).toBeInTheDocument();
	expect(dialog().getAllByLabelText(/^Network name for /)).toHaveLength(1);
});

test("a cleared folder clears every file below it, and the button count follows", async () => {
	// Arrange
	await importFolder(
		directory("scenarios", [
			fakeFile("base.nc"),
			directory("2030", [
				fakeFile("high_demand.nc"),
				directory("regions", [fakeFile("north.nc")]),
			]),
		]),
	);

	// Act
	await userEvent.click(box("scenarios/2030/"));

	// Assert
	expect(box("scenarios/2030/high_demand.nc")).not.toBeChecked();
	expect(box("scenarios/2030/regions/north.nc")).not.toBeChecked();
	expect(box("scenarios/2030/regions/")).not.toBeChecked();
	expect(box("scenarios/")).toBePartiallyChecked();
	expect(box("Select all")).toBePartiallyChecked();
	expect(importButton()).toHaveAccessibleName("Import 1 network");
	expect(dialog().getByText("1 of 3 selected")).toBeInTheDocument();

	// Act
	await userEvent.click(box("Select all"));

	// Assert
	expect(box("scenarios/2030/regions/north.nc")).toBeChecked();
	expect(importButton()).toHaveAccessibleName("Import 3 networks");

	// Act
	await userEvent.click(box("Select all"));

	// Assert
	expect(box("scenarios/base.nc")).not.toBeChecked();
	expect(
		dialog().getByRole("button", { name: "Import 0 networks" }),
	).toBeDisabled();
});

test("two selected rows with the same name disable the import, and a cleared row frees its name", async () => {
	// Arrange
	await importFolder(
		directory("scenarios", [fakeFile("base.nc"), fakeFile("high.nc")]),
	);

	// Act
	await userEvent.clear(nameOf("scenarios/base.nc"));
	await userEvent.type(nameOf("scenarios/base.nc"), "HIGH");

	// Assert
	expect(
		dialog().getAllByText("Another selected file has the name high."),
	).not.toHaveLength(0);
	expect(importButton()).toBeDisabled();

	// Act
	await userEvent.click(box("scenarios/high.nc"));

	// Assert
	expect(importButton()).toBeEnabled();
	expect(importButton()).toHaveAccessibleName("Import 1 network");
	expect(
		dialog().queryByText(/Another selected file has the name/),
	).not.toBeInTheDocument();
});

test("a name the person types with a refused character disables the import", async () => {
	// Arrange
	await importFolder(directory("scenarios", [fakeFile("base.nc")]));

	// Act
	await userEvent.type(nameOf("scenarios/base.nc"), "#");

	// Assert
	expect(
		dialog().getByText("A name cannot contain /, ? or #"),
	).toBeInTheDocument();
	expect(importButton()).toBeDisabled();
});

test("a name in use in the project gets the next free name and a warning", async () => {
	// Act
	await importFolder(
		directory("scenarios", [fakeFile("example_3.nc")]),
		networkPage([network("Sandbox", "example_3")]),
	);

	// Assert
	expect(nameOf("scenarios/example_3.nc")).toHaveValue("example_3 2");
	expect(
		dialog().getByText("example_3 is taken in Sandbox. example_3 2 is free."),
	).toBeInTheDocument();
	expect(importButton()).toBeEnabled();
});

test("a stem with a space at its end is named as the trimmed stem, so it takes the next free name beside the same stem", async () => {
	// Act
	await importFolder(
		directory("scenarios", [fakeFile("foo .nc"), fakeFile("foo.nc")]),
	);

	// Assert
	expect(
		[nameOf("scenarios/foo .nc"), nameOf("scenarios/foo.nc")]
			.map((input) => (input as HTMLInputElement).value)
			.sort(),
	).toEqual(["foo", "foo 2"]);
	expect(importButton()).toBeEnabled();
});

test("a taken name of 100 characters is shortened to make room, so its free name stays within 100", async () => {
	// Arrange
	const stem = `${"a".repeat(50)}${"b".repeat(50)}`;

	// Act
	await importFolder(
		directory("scenarios", [fakeFile(`${stem}.nc`)]),
		networkPage([network("Sandbox", stem)]),
	);

	// Assert
	const name = (nameOf(`scenarios/${stem}.nc`) as HTMLInputElement).value;
	expect(name.length).toBeLessThanOrEqual(100);
	expect(name).toBe(`${"a".repeat(49)}…${"b".repeat(48)}`);
	expect(
		dialog().getByText(
			`Shortened to 100 characters or fewer. ${stem} is taken in Sandbox. ${name} is free.`,
		),
	).toBeInTheDocument();
});

test("a character a name cannot hold is replaced with _, and a long name is shortened, each with a warning", async () => {
	// Arrange
	const long = "a_very_long_folder_name_of_scenarios";
	const folder = directory("scenarios", [
		directory("run #1?", [fakeFile("base.nc")]),
		directory(long, [
			directory(`${long}_2`, [directory(`${long}_3`, [fakeFile("stem.nc")])]),
		]),
	]);

	// Act
	await importFolder(folder);

	// Assert
	expect(nameOf("scenarios/run #1?/base.nc")).toHaveValue("run _1_ - base");
	expect(dialog().getByText("Replaced # and ? with _.")).toBeInTheDocument();
	const shortened = nameOf(
		`scenarios/${long}/${long}_2/${long}_3/stem.nc`,
	) as HTMLInputElement;
	expect(shortened.value).toBe(`… - ${long}_2 - ${long}_3 - stem`);
	expect(shortened.value.length).toBeLessThanOrEqual(100);
	expect(
		dialog().getByText("Shortened to 100 characters or fewer."),
	).toBeInTheDocument();
});

test("a file the app refuses shows why, with its box off and disabled", async () => {
	// Act
	await importFolder(
		directory("scenarios", [
			fakeFile("base.nc"),
			fakeFile("huge.nc", 2 ** 30 + 1),
		]),
	);

	// Assert
	expect(box("scenarios/huge.nc")).not.toBeChecked();
	expect(box("scenarios/huge.nc")).toHaveAttribute("aria-disabled", "true");
	expect(
		dialog().getByText(
			"The file is larger than 1 GiB, the most the server takes.",
		),
	).toBeInTheDocument();
	expect(importButton()).toHaveAccessibleName("Import 1 network");
	expect(dialog().getByText("1 of 1 selected")).toBeInTheDocument();
});

test("a folder with no .nc files says so, with the files left out", async () => {
	// Act
	await importFolder(
		directory("scenarios", [fakeFile("notes.csv"), fakeFile("demand.csv")]),
	);

	// Assert
	expect(dialog().getByText(/holds no \.nc files/)).toHaveTextContent(
		"scenarios/ holds no .nc files.",
	);
	expect(dialog().getByText("2 files left out: 2 .csv.")).toBeInTheDocument();
	expect(
		dialog().getByRole("button", { name: "Choose another folder" }),
	).toBeInTheDocument();
});

test("an empty chosen folder says the folder holds no .nc files", async () => {
	// Arrange
	await openShell();
	await chooseFolderFromTheTree();

	// Act
	// userEvent.upload sends no change for an empty list, which a browser does.
	fireEvent.change(screen.getByLabelText("Folder to import"), {
		target: { files: [] },
	});

	// Assert
	await screen.findByRole("dialog", { name: "Import networks into Sandbox" });
	expect(
		dialog().getByText("The folder holds no .nc files."),
	).toBeInTheDocument();
});

test("a folder keeps only the files of an extension the server imports", async () => {
	// Arrange
	server.use(
		getGetCapabilitiesMockHandler(capabilitiesWithFormats([PYPSA_HDF5])),
	);

	// Act
	await importFolder(
		directory("scenarios", [fakeFile("high.h5"), fakeFile("low.nc")]),
	);

	// Assert
	expect(await dialog().findByText(/1 \.h5 file found/)).toBeInTheDocument();
	expect(nameOf("scenarios/high.h5")).toHaveValue("high");
	expect(
		dialog().queryByLabelText("Network name for scenarios/low.nc"),
	).not.toBeInTheDocument();
	expect(
		dialog().getByText(/1 other file left out: 1 \.nc\./),
	).toBeInTheDocument();
});

test("with no format the server imports, the dialog says the server cannot import files", async () => {
	// Arrange
	server.use(getGetCapabilitiesMockHandler(capabilitiesWithFormats([])));
	await openShell();

	// Act
	act(() =>
		openImportNetworks("Sandbox", {
			kind: "dropped",
			entries: droppedEntries(directory("scenarios", [fakeFile("low.nc")])),
		}),
	);

	// Assert
	expect(
		await dialog().findByText("This server cannot import network files."),
	).toBeInTheDocument();
	expect(
		dialog().queryByRole("button", { name: /^Import \d+ networks?$/ }),
	).not.toBeInTheDocument();
});

test("a failed read of the formats says so, and Try again reads them again", async () => {
	// Arrange
	await openShell();
	server.use(
		http.get(
			"*/capabilities",
			() => problemResponse(503, "unavailable", "The server is busy."),
			{ once: true },
		),
	);
	act(() =>
		openImportNetworks("Sandbox", {
			kind: "dropped",
			entries: droppedEntries(directory("scenarios", [fakeFile("low.nc")])),
		}),
	);
	expect(
		await dialog().findByText(
			"Could not read which files this server imports.",
		),
	).toBeInTheDocument();
	expect(dialog().queryByText(/^Reading/)).not.toBeInTheDocument();

	// Act
	await userEvent.click(dialog().getByRole("button", { name: "Try again" }));

	// Assert
	expect(
		await dialog().findByLabelText("Network name for scenarios/low.nc"),
	).toHaveValue("low");
});

// Each upload waits until the test lets it through. `refuse(name, n)` may answer
// upload n with a refusal; otherwise it is accepted as import i-<n>, and
// `ends(name, n)` says how that import ends.
function arrangeUploads(
	ends: (name: string, n: number) => Partial<NetworkImport>,
	refuse: (name: string, n: number) => Response | undefined = () => undefined,
) {
	const sent: string[] = [];
	const named: string[] = [];
	const formats: (string | null)[] = [];
	const held: (() => void)[] = [];
	server.use(
		http.post("*/projects/:project/networks:import", async ({ request }) => {
			const body = await request.text();
			sent.push(/name="file"; filename="([^"]*)"/.exec(body)?.[1] ?? "");
			const query = new URL(request.url).searchParams;
			const name = query.get("name") ?? "";
			named.push(name);
			formats.push(query.get("format"));
			const n = sent.length;
			await new Promise<void>((resolve) => held.push(resolve));
			return (
				refuse(name, n) ??
				HttpResponse.json(networkImport(`i-${n}`, { name }), { status: 202 })
			);
		}),
		http.get("*/imports/:id", ({ params }) => {
			const n = Number((params.id as string).slice(2));
			const name = named[n - 1] ?? "";
			return HttpResponse.json(
				networkImport(params.id as string, { name, ...ends(name, n) }),
			);
		}),
	);
	return {
		sent,
		named,
		formats,
		letThrough: async (count: number) => {
			await waitFor(() => expect(sent).toHaveLength(count));
			held[count - 1]?.();
		},
	};
}

function succeeded(name: string): Partial<NetworkImport> {
	return { status: "succeeded", network: network("Sandbox", name) };
}

// The open dialog hides the rest of the page from the accessibility tree.
function rail() {
	return within(
		screen.getByRole("navigation", { name: "Projects", hidden: true }),
	);
}

function statusOf(name: string) {
	return within(dialog().getByRole("listitem", { name }));
}

function rowNames() {
	return dialog()
		.getAllByRole("listitem")
		.map((row) => row.getAttribute("aria-label"));
}

async function tick(ms = 2_000) {
	await act(() => vi.advanceTimersByTimeAsync(ms));
}

function toasts() {
	return document.querySelectorAll("[data-sonner-toast]");
}

test("the files upload one at a time, in the order of the list, and the networks list refreshes after each import", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let listed = networkPage([]);
	const uploads = arrangeUploads((name) => {
		listed = networkPage([...listed.items, network("Sandbox", name)]);
		return succeeded(name);
	});
	const { router } = await importFolder(
		directory("scenarios", [
			directory("2030", [fakeFile("low.nc"), fakeFile("high.nc")]),
			fakeFile("base.nc"),
		]),
	);
	server.use(getListNetworksMockHandler(() => listed));

	// Act
	await userEvent.click(importButton());

	// Assert
	await waitFor(() => expect(uploads.sent).toHaveLength(1));
	expect(statusOf("base").getByText("Uploading")).toBeInTheDocument();
	expect(statusOf("2030 - high").getByText("Waiting")).toBeInTheDocument();
	expect(statusOf("2030 - low").getByText("Waiting")).toBeInTheDocument();

	// Act
	await uploads.letThrough(1);
	await waitFor(() => expect(uploads.sent).toHaveLength(2));

	// Assert
	expect(statusOf("2030 - high").getByText("Uploading")).toBeInTheDocument();
	expect(statusOf("2030 - low").getByText("Waiting")).toBeInTheDocument();

	// Act
	await tick();

	// Assert
	await waitFor(() =>
		expect(statusOf("base").getByText("Imported")).toBeInTheDocument(),
	);
	expect(rail().getByText("base")).toBeInTheDocument();
	expect(statusOf("2030 - high").getByText("Uploading")).toBeInTheDocument();

	// Act
	await uploads.letThrough(2);
	await uploads.letThrough(3);
	await tick();

	// Assert
	expect(uploads.sent).toEqual(["base.nc", "high.nc", "low.nc"]);
	await waitFor(() =>
		expect(statusOf("2030 - low").getByText("Imported")).toBeInTheDocument(),
	);
	await waitFor(() =>
		expect(rail().getByText("2030 - low")).toBeInTheDocument(),
	);
	expect(
		screen.getByRole("dialog", {
			name: "Imported 3 of 3 networks into Sandbox",
		}),
	).toBeInTheDocument();

	// Act
	await userEvent.click(
		dialog().getByRole("button", { name: "Open 2030 - high" }),
	);

	// Assert
	await waitFor(() =>
		expect(router.state.location.pathname).toBe(
			"/projects/Sandbox/networks/2030 - high",
		),
	);
	expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	expect(toasts()).toHaveLength(0);
});

test("each file uploads in the format chosen from the formats the server imports", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	server.use(
		getGetCapabilitiesMockHandler(
			capabilitiesWithFormats([CALLIOPE_NETCDF, PYPSA_NETCDF]),
		),
	);
	const uploads = arrangeUploads(succeeded);
	await importFolder(
		directory("scenarios", [fakeFile("low.nc"), fakeFile("high.nc")]),
	);
	expect(dialog().getByLabelText("Format")).toHaveTextContent("PyPSA NetCDF");

	// Act
	await userEvent.click(dialog().getByLabelText("Format"));
	const offered = await screen.findAllByRole("option");
	await userEvent.click(
		screen.getByRole("option", { name: "Calliope NetCDF" }),
	);
	await userEvent.click(importButton());
	await uploads.letThrough(1);
	await uploads.letThrough(2);

	// Assert
	expect(offered.map((option) => option.textContent)).toEqual([
		"Calliope NetCDF",
		"PyPSA NetCDF",
	]);
	expect(uploads.formats).toEqual(["calliope-netcdf", "calliope-netcdf"]);
	await tick();
	await waitFor(() =>
		expect(statusOf("high").getByText("Imported")).toBeInTheDocument(),
	);
	await waitFor(() =>
		expect(statusOf("low").getByText("Imported")).toBeInTheDocument(),
	);
});

test("a file the chosen format does not take shows why, with its box off and disabled, until a format that takes it is chosen", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	server.use(
		getGetCapabilitiesMockHandler(
			capabilitiesWithFormats([PYPSA_HDF5, PYPSA_NETCDF]),
		),
	);
	const uploads = arrangeUploads(succeeded);
	await importFolder(
		directory("scenarios", [fakeFile("high.h5"), fakeFile("low.nc")]),
	);
	expect(dialog().getByLabelText("Format")).toHaveTextContent("PyPSA HDF5");
	expect(box("scenarios/low.nc")).not.toBeChecked();
	expect(box("scenarios/low.nc")).toHaveAttribute("aria-disabled", "true");
	expect(
		dialog().getByText("low.nc is not a PyPSA HDF5 file."),
	).toBeInTheDocument();

	// Act
	await userEvent.click(dialog().getByLabelText("Format"));
	await userEvent.click(screen.getByRole("option", { name: "PyPSA NetCDF" }));

	// Assert
	expect(box("scenarios/low.nc")).toBeChecked();
	expect(box("scenarios/high.h5")).not.toBeChecked();
	expect(
		dialog().getByText("high.h5 is not a PyPSA NetCDF file."),
	).toBeInTheDocument();

	// Act
	await userEvent.click(importButton());
	await uploads.letThrough(1);

	// Assert
	expect(uploads.sent).toEqual(["low.nc"]);
	expect(uploads.formats).toEqual(["pypsa-netcdf"]);
	await tick();
	await waitFor(() =>
		expect(statusOf("low").getByText("Imported")).toBeInTheDocument(),
	);
});

test("an imported row offers Open while the rest still import", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads(succeeded);
	await importFolder(
		directory("scenarios", [fakeFile("a.nc"), fakeFile("b.nc")]),
	);
	await userEvent.click(importButton());

	// Act
	await uploads.letThrough(1);
	await tick();

	// Assert
	await waitFor(() =>
		expect(statusOf("a").getByRole("button", { name: "Open a" })).toBeEnabled(),
	);
	expect(statusOf("b").getByText("Uploading")).toBeInTheDocument();

	// Act
	await uploads.letThrough(2);
	await tick();

	// Assert
	await waitFor(() =>
		expect(statusOf("b").getByText("Imported")).toBeInTheDocument(),
	);
});

test("Stop the rest sends no further upload, and the rows not started show Stopped", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads(succeeded);
	await importFolder(
		directory("scenarios", [
			fakeFile("a.nc"),
			fakeFile("b.nc"),
			fakeFile("c.nc"),
		]),
	);
	await userEvent.click(importButton());
	await waitFor(() => expect(uploads.sent).toHaveLength(1));

	// Act
	await userEvent.click(
		dialog().getByRole("button", { name: "Stop the rest" }),
	);
	await uploads.letThrough(1);
	await tick();

	// Assert
	await waitFor(() =>
		expect(statusOf("a").getByText("Imported")).toBeInTheDocument(),
	);
	expect(statusOf("b").getByText("Stopped")).toBeInTheDocument();
	expect(statusOf("c").getByText("Stopped")).toBeInTheDocument();
	expect(uploads.sent).toEqual(["a.nc"]);
	expect(
		screen.getByRole("dialog", {
			name: "Imported 1 of 3 networks into Sandbox",
		}),
	).toBeInTheDocument();
});

test("a failed row shows why, sorts first once every import ends, and Retry sends the file again", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads((name, n) =>
		n === 2
			? {
					status: "failed",
					failure_reason: "network-file-unreadable",
					load_failure_reason: "unreadable_content",
					error:
						"Could not read z.nc. Check that the file holds a network in this format. Then upload it again.",
				}
			: succeeded(name),
	);
	await importFolder(
		directory("scenarios", [fakeFile("a.nc"), fakeFile("z.nc")]),
	);
	await userEvent.click(importButton());
	await uploads.letThrough(1);
	await uploads.letThrough(2);

	// Act
	await tick();

	// Assert
	await waitFor(() =>
		expect(
			screen.getByRole("dialog", {
				name: "Imported 1 of 2 networks into Sandbox",
			}),
		).toBeInTheDocument(),
	);
	expect(rowNames()).toEqual(["z", "a"]);
	expect(statusOf("z").getByText("Failed")).toBeInTheDocument();
	expect(
		statusOf("z").getByText(
			"Could not read z.nc. Check that the file holds a network in this format. Then upload it again.",
		),
	).toBeInTheDocument();

	// Act
	await userEvent.click(statusOf("z").getByRole("button", { name: "Retry z" }));
	await uploads.letThrough(3);
	await tick();

	// Assert
	await waitFor(() =>
		expect(statusOf("z").getByText("Imported")).toBeInTheDocument(),
	);
	expect(uploads.sent).toEqual(["a.nc", "z.nc", "z.nc"]);
	expect(
		screen.getByRole("dialog", {
			name: "Imported 2 of 2 networks into Sandbox",
		}),
	).toBeInTheDocument();
});

test("a name taken at the upload offers Retry as the next free name, which sends the file under it", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	let listed = networkPage([]);
	const uploads = arrangeUploads(succeeded, (name, n) => {
		if (n !== 1) {
			return undefined;
		}
		listed = networkPage([network("Sandbox", name)]);
		return problemResponse(
			409,
			"network-exists",
			`A network named ${name} already exists in Sandbox.`,
		);
	});
	await importFolder(directory("scenarios", [fakeFile("base.nc")]));
	server.use(getListNetworksMockHandler(() => listed));
	await userEvent.click(importButton());

	// Act
	await uploads.letThrough(1);

	// Assert
	expect(
		await dialog().findByText(
			"A network named base already exists in Sandbox.",
		),
	).toBeInTheDocument();

	// Act
	await userEvent.click(
		await dialog().findByRole("button", { name: "Retry as base 2" }),
	);
	await uploads.letThrough(2);
	await tick();

	// Assert
	await waitFor(() =>
		expect(statusOf("base 2").getByText("Imported")).toBeInTheDocument(),
	);
	expect(uploads.named).toEqual(["base", "base 2"]);
});

test("a file moved or deleted before its turn fails with that reason, and the next file goes on", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads(succeeded);
	const moved = fakeFile("moved.nc");
	moved.slice = () =>
		({
			arrayBuffer: () =>
				Promise.reject(new DOMException("Gone.", "NotFoundError")),
		}) as unknown as Blob;
	await importFolder(directory("scenarios", [moved, fakeFile("ok.nc")]));

	// Act
	await userEvent.click(importButton());
	await uploads.letThrough(1);
	await tick();

	// Assert
	await waitFor(() =>
		expect(statusOf("ok").getByText("Imported")).toBeInTheDocument(),
	);
	expect(
		statusOf("moved").getByText(
			"The file was moved, changed or deleted after the folder was read.",
		),
	).toBeInTheDocument();
	expect(uploads.sent).toEqual(["ok.nc"]);
});

// A toast's action is clicked with fireEvent: userEvent's pointerdown reaches Sonner,
// which calls setPointerCapture, and jsdom has none.
test("a dialog closed during the imports gives one toast, and Show opens the progress list again after a move to another page", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads(succeeded);
	const { router } = await importFolder(
		directory("scenarios", [fakeFile("a.nc"), fakeFile("b.nc")]),
	);
	await userEvent.click(importButton());
	await waitFor(() => expect(uploads.sent).toHaveLength(1));

	// Act
	await userEvent.click(
		dialog().getByRole("button", { name: "Continue in background" }),
	);

	// Assert
	expect(
		await screen.findByText("Importing 2 networks into Sandbox. 0 done."),
	).toBeInTheDocument();
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);

	// Act
	await act(() => router.navigate({ to: "/projects" }));
	await uploads.letThrough(1);
	await uploads.letThrough(2);
	await tick();

	// Assert
	expect(
		await screen.findByText("Imported 2 networks into Sandbox."),
	).toBeInTheDocument();
	expect(toasts()).toHaveLength(1);

	// Act
	await tick(60_000);

	// Assert
	expect(toasts()).toHaveLength(1);

	// Act
	fireEvent.click(screen.getByRole("button", { name: "Show" }));

	// Assert
	expect(
		await screen.findByRole("dialog", {
			name: "Imported 2 of 2 networks into Sandbox",
		}),
	).toBeInTheDocument();
	expect(statusOf("a").getByText("Imported")).toBeInTheDocument();
	expect(router.state.location.pathname).toBe("/projects");
});

test("a folder import that fails in the background says how many failed", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads((name, n) =>
		n === 1
			? { status: "failed", failure_reason: "dispatch-error" }
			: succeeded(name),
	);
	await importFolder(
		directory("scenarios", [fakeFile("a.nc"), fakeFile("b.nc")]),
	);
	await userEvent.click(importButton());

	// Act
	await userEvent.keyboard("{Escape}");
	await uploads.letThrough(1);
	await uploads.letThrough(2);
	await tick();

	// Assert
	expect(
		await screen.findByText("Imported 1 of 2 networks into Sandbox. 1 failed."),
	).toBeInTheDocument();
	expect(toasts()).toHaveLength(1);

	// Act
	await tick(60_000);

	// Assert
	expect(
		screen.getByText("Imported 1 of 2 networks into Sandbox. 1 failed."),
	).toBeInTheDocument();
});

test("a background folder import's toast stays when swiped away", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads((name, n) =>
		n === 1
			? { status: "failed", failure_reason: "dispatch-error" }
			: succeeded(name),
	);
	await importFolder(
		directory("scenarios", [fakeFile("a.nc"), fakeFile("b.nc")]),
	);
	await userEvent.click(importButton());
	await userEvent.keyboard("{Escape}");
	await uploads.letThrough(1);
	await uploads.letThrough(2);
	await tick();
	const words = "Imported 1 of 2 networks into Sandbox. 1 failed.";
	const toast = (await screen.findByText(words)).closest(
		"[data-sonner-toast]",
	) as HTMLElement;
	// jsdom has no pointer capture, which Sonner takes as a swipe starts.
	toast.setPointerCapture = () => {};

	// Act
	fireEvent.pointerDown(toast, { pointerId: 1, clientX: 0, clientY: 0 });
	fireEvent.pointerMove(toast, { pointerId: 1, clientX: 0, clientY: 50 });
	fireEvent.pointerMove(toast, { pointerId: 1, clientX: 0, clientY: 100 });
	fireEvent.pointerUp(toast, { pointerId: 1, clientX: 0, clientY: 100 });
	await tick(1_000);

	// Assert
	expect(screen.getByText(words)).toBeInTheDocument();
	expect(toasts()).toHaveLength(1);
});

test("a folder opened while imports run leaves them going in the background, with their toast", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads(succeeded);
	await importFolder(directory("scenarios", [fakeFile("a.nc")]));
	await userEvent.click(importButton());
	await waitFor(() => expect(uploads.sent).toHaveLength(1));

	// Act
	act(() =>
		openImportNetworks("Sandbox", {
			kind: "dropped",
			entries: droppedEntries(directory("more", [fakeFile("c.nc")])),
		}),
	);

	// Assert
	expect(
		await screen.findByLabelText("Network name for more/c.nc"),
	).toBeInTheDocument();
	expect(
		screen.getByText("Importing 1 network into Sandbox. 0 done."),
	).toBeInTheDocument();

	// Act
	await uploads.letThrough(1);
	await tick();

	// Assert
	expect(
		await screen.findByText("Imported 1 network into Sandbox."),
	).toBeInTheDocument();
});

test("a failed row opens the import's detail, which lists each place in the file", async () => {
	// Arrange
	vi.useFakeTimers({ shouldAdvanceTime: true });
	const uploads = arrangeUploads(() => ({
		status: "failed",
		file_name: "a.nc",
		failure_reason: "invalid-network-values",
		error: "the file holds 1 problem: Generator 'gas 1' p_nom",
		problems: [
			{
				type: "attribute-refused",
				component_type: "Generator",
				name: "gas 1",
				attribute: "p_nom",
				message:
					"p_nom is 'a lot', which is not a number. Put a number in the file, then import it again.",
			},
		],
	}));
	await importFolder(directory("scenarios", [fakeFile("a.nc")]));
	await userEvent.click(importButton());
	await uploads.letThrough(1);
	await tick();
	await waitFor(() =>
		expect(statusOf("a").getByText("Failed")).toBeInTheDocument(),
	);

	// Act
	await userEvent.click(
		statusOf("a").getByRole("button", { name: "Details of a" }),
	);

	// Assert
	const detail = within(
		await screen.findByRole("dialog", { name: "Could not import a.nc" }),
	);
	expect(
		detail.getByText(
			"Generator 'gas 1' p_nom: p_nom is 'a lot', which is not a number. Put a number in the file, then import it again.",
		),
	).toBeInTheDocument();
});
