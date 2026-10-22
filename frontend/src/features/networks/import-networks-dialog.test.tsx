import { afterEach, expect, test, vi } from "vitest";
import { getListNetworksMockHandler } from "#/sdk/generated/networks/networks.msw";
import {
	getGetProjectMockHandler,
	getListProjectsMockHandler,
} from "#/sdk/generated/projects/projects.msw";
import {
	chosenFolder,
	directory,
	droppedEntries,
	type FakeDirectory,
	fakeFile,
} from "#/test/drop";
import { tree } from "#/test/explorer";
import { network, networkPage, project, projectPage } from "#/test/fixtures";
import {
	act,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	within,
} from "#/test/render";
import { server } from "#/test/server";
import { openImportNetworks } from "./import-networks-opener";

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

async function importFolder(folder: FakeDirectory, listed = networkPage([])) {
	const rendered = await openShell(listed);
	await userEvent.click(
		tree().getByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import folder" }),
	);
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
	await userEvent.click(
		tree().getByRole("button", { name: "Sandbox actions" }),
	);
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Import folder" }),
	);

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
