import type { QueryClient } from "@tanstack/react-query";
import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type {
	ComponentBody,
	FieldDescription,
	NetworkSeries,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkSeriesIndexMockHandler,
	getGetNetworkSeriesMockHandler,
} from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import {
	getGetFrameworkResponseMock,
	getListFrameworksMockHandler,
} from "@tz-ps-conductor/sdk/generated/registry/registry.msw";
import axe from "axe-core";
import { beforeEach, expect, test, vi } from "vitest";
import { gridTestId } from "@/components/data-grid/testing";
import { axisFingerprint } from "@/features/drafts/series-draft";
import {
	DRAFT_STORE,
	draftKey,
	draftsSettled,
	updateDraft,
	updateSeries,
} from "@/features/drafts/store";
import { useDraftUndo } from "@/features/drafts/use-draft-undo";
import { withCells } from "@/features/series/cell-edits";
import { loadSeries } from "@/features/series/load-series";
import { seriesQueryOptions } from "@/features/series/series-read";
import { arrange, field, NETWORK } from "@/test/components";
import { captureDownloads } from "@/test/download";
import {
	holdIndexedDbWrites,
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";
import {
	act,
	createEvent,
	fireEvent,
	renderWithRouter,
	screen,
	userEvent,
	waitFor,
	within,
} from "@/test/render";
import { server } from "@/test/server";
import { startUserpilot } from "@/test/usage-events";

const FIELDS: FieldDescription[] = [
	field("bus", { value_type: "string", required: true, rank: 1 }),
	field("p_nom", { group: "capacity", unit: "MW", default: 0, rank: 2 }),
	field("p_max_pu", {
		group: "operation",
		unit: "p.u.",
		default: 1,
		series: "optional",
		rank: 3,
	}),
];

const generator = (name: string, body: Record<string, unknown>) =>
	({ component_type: "Generator", name, ...body }) as ComponentBody;

const GENERATORS = [
	generator("Z1 gas", { bus: "Z1", p_nom: 1600 }),
	generator("Z2 wind", { bus: "Z2", p_nom: 900 }),
];

const HOURLY = [
	"2030-01-01 00:00",
	"2030-01-01 01:00",
	"2030-01-01 02:00",
	"2030-01-01 03:00",
	"2030-01-01 04:00",
	"2030-01-01 05:00",
	"2030-01-01 06:00",
];

const KEY = draftKey("gb", "zonal");

const downloads = captureDownloads();

function arrangeAxis(timesteps = HOURLY) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": timesteps.length } } },
		timesteps,
	});
	server.use(
		getGetNetworkSeriesMockHandler(
			(): NetworkSeries => ({
				version_id: "v7",
				timesteps,
				series: {
					generators: {
						p_max_pu: { "Z2 wind": timesteps.map(() => 0.5) },
					},
				},
			}),
		),
	);
}

beforeEach(() => {
	localStorage.clear();
	arrangeAxis();
});

const csv = (text: string, name = "wind.csv") =>
	new File([text], name, { type: "text/csv" });

const THREE_HOURLY = [
	"time,value",
	"2019-01-01 00:00,0",
	"2019-01-01 03:00,3",
	"2019-01-01 06:00,6",
].join("\n");

async function open() {
	const shown = await renderWithRouter({
		initialLocation: `${NETWORK}/components/generators`,
	});
	await screen.findByTestId(gridTestId.cell("Z1 gas", "name"));
	return shown;
}

async function openPanel() {
	const user = userEvent.setup({ applyAccept: false });
	const { queryClient } = await open();
	await user.click(
		within(
			screen.getByTestId(gridTestId.cell("Z2 wind", "p_max_pu")),
		).getByRole("button", { name: /^Series · [\d,]+ steps$/ }),
	);
	const panel = await screen.findByRole("region", { name: "Z2 wind" });
	await within(panel).findByRole("grid");
	return { user, panel, queryClient };
}

async function openDialog() {
	const opened = await openPanel();
	await opened.user.click(
		within(opened.panel).getByRole("button", { name: "Load CSV" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Load p_max_pu for Z2 wind",
	});
	return { ...opened, dialog: within(dialog), element: dialog };
}

function chooser() {
	const input = document.querySelector<HTMLInputElement>(
		'[role="dialog"] input[type="file"]',
	);
	if (input === null) throw new Error("No file input in the dialog");
	return input;
}

const values = (panel: HTMLElement) =>
	within(panel)
		.getAllByRole("gridcell", { name: /^[\d.]+$/ })
		.map((each) => each.textContent);

function dropOnWindow(files: File[]) {
	const dataTransfer = { files, types: ["Files"], dropEffect: "none" };
	fireEvent(
		document.body,
		createEvent.dragEnter(document.body, { dataTransfer }),
	);
	fireEvent(
		document.body,
		createEvent.dragOver(document.body, { dataTransfer }),
	);
	const drop = createEvent.drop(document.body, { dataTransfer });
	fireEvent(document.body, drop);
	return drop;
}

async function stored() {
	await act(async () => draftsSettled());
	return storedInIndexedDb("conductor", DRAFT_STORE, KEY) as
		| {
				values?: Record<string, Record<string, Record<string, Float64Array>>>;
				seriesBaseAxis?: { count: number };
		  }
		| undefined;
}

test("Load CSV in the panel's footer opens a dialog naming the series and what it holds", async () => {
	// Arrange / Act
	const { dialog } = await openDialog();

	// Assert
	expect(dialog.getByText("A series of 7 values")).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Load into draft" }),
	).toBeDisabled();
	expect(dialog.getByRole("button", { name: "Choose a file" })).toBeVisible();
});

test("a 3-hourly 2019 file fits the hourly 2030 axis, and Load puts the fitted series in the draft", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();

	// Act
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
	await waitFor(() =>
		expect(
			within(panel).getByText("Mean").nextElementSibling,
		).toHaveTextContent("3"),
	);
	expect(values(panel).slice(0, 7)).toEqual([
		"0",
		"1",
		"2",
		"3",
		"4",
		"5",
		"6",
	]);
	const record = await stored();
	expect(
		Array.from(record?.values?.generators?.p_max_pu?.["Z2 wind"] ?? []),
	).toEqual([0, 1, 2, 3, 4, 5, 6]);
	expect(record?.seriesBaseAxis?.count).toBe(7);
});

test("a load stored in the draft sends series_edited with the cells it wrote", async () => {
	// Arrange
	const track = startUserpilot();
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Act
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
	expect(
		track.mock.calls.filter(([event]) => event === "series_edited"),
	).toEqual([
		[
			"series_edited",
			{
				via: "load_file",
				component_type: "generators",
				attribute: "p_max_pu",
				cells: 7,
			},
		],
	]);
});

test("Undo takes the whole load back", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));
	await waitFor(() =>
		expect(
			within(panel).getByText("Mean").nextElementSibling,
		).toHaveTextContent("3"),
	);

	// Act
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	await waitFor(() =>
		expect(
			within(panel).getByText("Mean").nextElementSibling,
		).toHaveTextContent("0.5"),
	);
});

test("the column picker reads the value from the column chosen", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	const file = [
		"time,a,b",
		"2019-01-01 00:00,0,10",
		"2019-01-01 03:00,3,13",
		"2019-01-01 06:00,6,16",
	].join("\n");

	// Act
	await user.upload(chooser(), csv(file));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	await user.click(dialog.getByRole("combobox", { name: "Value column" }));
	await user.click(await screen.findByRole("option", { name: "Column 3: b" }));
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	const record = await stored();
	expect(
		Array.from(record?.values?.generators?.p_max_pu?.["Z2 wind"] ?? []),
	).toEqual([10, 11, 12, 13, 14, 15, 16]);
});

test("holding the last value between the file's values is a choice the fit offers", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Act
	await user.click(dialog.getByRole("radio", { name: "Hold the last value" }));
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	const record = await stored();
	expect(
		Array.from(record?.values?.generators?.p_max_pu?.["Z2 wind"] ?? []),
	).toEqual([0, 0, 0, 3, 3, 3, 6]);
});

test("a file over 50 MB is refused before it is read", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	const big = csv(THREE_HOURLY);
	Object.defineProperty(big, "size", { value: 50_000_001 });
	const read = vi.spyOn(big, "text");

	// Act
	await user.upload(chooser(), big);

	// Assert
	expect(
		await dialog.findByText("The file is over 50 MB, the most a load takes."),
	).toBeVisible();
	expect(read).not.toHaveBeenCalled();
	expect(
		dialog.getByRole("button", { name: "Load into draft" }),
	).toBeDisabled();
});

test("a file that is not a .csv is refused", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.upload(chooser(), csv("x", "wind.txt"));

	// Assert
	expect(await dialog.findByText("Choose a .csv file.")).toBeVisible();
});

test("a value that is not a number names its row and keeps Load off", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.upload(
		chooser(),
		csv("time,value\n2019-01-01 00:00,0\n2019-01-01 03:00,high"),
	);

	// Assert
	expect(
		await dialog.findByText("Row 3 holds no number in value."),
	).toBeVisible();
	expect(
		dialog.getByRole("button", { name: "Load into draft" }),
	).toBeDisabled();
});

test("rows pasted from a spreadsheet load as a file would", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(dialog.getByRole("button", { name: "Choose a file" }));
	await user.paste(THREE_HOURLY);

	// Assert
	expect(
		await dialog.findByRole("heading", {
			name: "Fit to the network's timesteps",
		}),
	).toBeVisible();
	expect(dialog.getByText("clipboard.csv")).toBeVisible();
});

test("a .csv dropped on the window while the dialog is open loads into it, and no page overlay shows", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	const drop = dropOnWindow([csv(THREE_HOURLY)]);

	// Assert
	expect(drop.defaultPrevented).toBe(true);
	expect(
		await dialog.findByRole("heading", {
			name: "Fit to the network's timesteps",
		}),
	).toBeVisible();
	expect(screen.queryByText(/^Drop to import/)).toBeNull();
	expect(screen.queryByRole("dialog", { name: /^Import/ })).toBeNull();
});

test("the dialog says a file may be dropped anywhere while one is dragged over the window", async () => {
	// Arrange
	const { dialog } = await openDialog();
	const dataTransfer = { files: [], types: ["Files"], dropEffect: "none" };

	// Act
	fireEvent(
		document.body,
		createEvent.dragEnter(document.body, { dataTransfer }),
	);

	// Assert
	expect(
		await dialog.findByText("Drop anywhere on this dialog."),
	).toBeVisible();
	expect(screen.queryByText(/^Drop to import/)).toBeNull();
});

test("a load into a series only the draft holds replaces it, and a typed cell goes with it", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z2 wind": { "0": "0.9" } } } },
	});
	const { user, dialog } = await openDialog();

	// Act
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	const record = (await stored()) as
		| {
				series?: object;
				values?: Record<string, Record<string, Record<string, Float64Array>>>;
		  }
		| undefined;
	expect(record?.series).toEqual({});
	expect(
		Array.from(record?.values?.generators?.p_max_pu?.["Z2 wind"] ?? []),
	).toEqual([0, 1, 2, 3, 4, 5, 6]);
});

test("the open dialog has no accessibility violations", async () => {
	// Arrange
	const { user, dialog, element } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Act
	const results = await axe.run(element);

	// Assert
	expect(results.violations).toEqual([]);
});

test("Download CSV template saves every timestep with its value left empty", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.click(
		dialog.getByRole("button", { name: "Download CSV template" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(downloads[0]?.fileName).toBe("Z2 wind-p_max_pu-template.csv");
	const lines = (await downloads[0]?.text)?.trim().split(/\r?\n/);
	expect(lines?.[0]).toBe("timestep,p_max_pu [p.u.]");
	expect(lines).toHaveLength(8);
	expect(lines?.[1]).toBe("2030-01-01 00:00,");
});

test("Download CSV template sends series_template_downloaded", async () => {
	// Arrange
	const track = startUserpilot();
	const { user, dialog } = await openDialog();

	// Act
	await user.click(
		dialog.getByRole("button", { name: "Download CSV template" }),
	);

	// Assert
	await waitFor(() => expect(downloads).toHaveLength(1));
	expect(track.mock.calls).toEqual([["series_template_downloaded"]]);
});

test("a second row named after one of the network's own labels is data, so its value is checked", async () => {
	// Arrange
	arrangeAxis(["peak", "off-peak"]);
	const { user, dialog } = await openDialog();

	// Act
	await user.upload(chooser(), csv("timestep,power\npeak,bad\noff-peak,4"));

	// Assert
	expect(
		await dialog.findByText("Row 2 holds no number in power."),
	).toBeVisible();
});

test("a .nc dropped with the series dialog closed reaches the network drop", async () => {
	// Arrange
	server.use(
		getListFrameworksMockHandler({
			items: [getGetFrameworkResponseMock({ name: "pypsa" })],
		}),
	);
	await openPanel();

	// Act
	dropOnWindow([new File(["x"], "network.nc")]);

	// Assert
	expect(
		await screen.findByRole("dialog", { name: "New network" }),
	).toBeVisible();
});

test("Cancel then reopening starts with no file", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	await user.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

	// Act
	await user.click(within(panel).getByRole("button", { name: "Load CSV" }));

	// Assert
	const again = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for Z2 wind" }),
	);
	expect(again.getByRole("button", { name: "Choose a file" })).toBeVisible();
	expect(again.queryByText("wind.csv")).toBeNull();
});

test("a load the draft does not store keeps the dialog and its preview, and says so", async () => {
	// Arrange
	const track = startUserpilot();
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	refuseIndexedDbWrites();

	// Act
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	expect(await dialog.findByRole("alert")).toHaveTextContent(
		"The load was not saved to your draft.",
	);
	expect(
		dialog.getByRole("heading", { name: "Fit to the network's timesteps" }),
	).toBeVisible();
	expect(
		track.mock.calls.filter(([event]) => event === "series_edited"),
	).toEqual([]);
});

test("several files dropped at once are refused rather than the first previewed", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	dropOnWindow([csv(THREE_HOURLY, "a.csv"), csv(THREE_HOURLY, "b.csv")]);

	// Assert
	expect(
		await dialog.findByText("Drop one .csv file at a time."),
	).toBeVisible();
	expect(dialog.queryByText("a.csv")).toBeNull();
	expect(
		dialog.getByRole("button", { name: "Load into draft" }),
	).toBeDisabled();
});

test("a folder dropped on the dialog is refused", async () => {
	// Arrange
	const { dialog } = await openDialog();

	// Act
	fireEvent.drop(document.body, {
		dataTransfer: {
			files: [csv(THREE_HOURLY, "folder.csv")],
			types: ["Files"],
			items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }],
		},
	});

	// Assert
	expect(
		await dialog.findByText("Drop one .csv file at a time."),
	).toBeVisible();
});

test("the next file starts from the default fit choices", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	await user.click(dialog.getByRole("radio", { name: "Hold the last value" }));

	// Act
	await user.click(dialog.getByRole("button", { name: "Change" }));
	await user.upload(chooser(), csv(THREE_HOURLY, "other.csv"));
	await dialog.findByText("other.csv");

	// Assert
	expect(
		await dialog.findByRole("radio", { name: "Straight line" }),
	).toBeChecked();
});

test("a column's problem is read with its picker", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.upload(
		chooser(),
		csv("time,value\n2019-01-01 00:00,0\n2019-01-01 03:00,high"),
	);

	// Assert
	expect(
		await dialog.findByRole("combobox", { name: "Value column" }),
	).toHaveAccessibleDescription("Row 3 holds no number in value.");
});

const meanOf = (panel: HTMLElement) =>
	within(panel).getByText("Mean").nextElementSibling;

test("after a refused load, a retry once storage recovers is one change, so one Undo takes it back", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	const recover = refuseIndexedDbWrites();
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));
	await dialog.findByRole("alert");

	// Act
	recover();
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.5"));
});

test("Load is off while a write is pending, so two clicks make one edit", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	const release = holdIndexedDbWrites();

	// Act
	const load = dialog.getByRole("button", { name: "Load into draft" });
	fireEvent.click(load);
	fireEvent.click(load);
	release();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.5"));
});

test("a refused drop leaves the file already chosen in place, with its own alert", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY, "a.csv"));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Act
	dropOnWindow([csv(THREE_HOURLY, "b.csv"), csv(THREE_HOURLY, "c.csv")]);

	// Assert
	expect(
		await dialog.findByText("Drop one .csv file at a time."),
	).toBeVisible();
	expect(dialog.getByText("a.csv")).toBeVisible();
	expect(dialog.getByRole("button", { name: "Load into draft" })).toBeEnabled();
});

test("a refused load is dropped by its operation, so a later edit made before the refusal cannot flush it", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	const release = holdIndexedDbWrites();
	const recover = refuseIndexedDbWrites();
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));
	const other = {
		type: "generators",
		attribute: "p_max_pu",
		component: "Z1 gas",
	};
	updateSeries("gb", "zonal", "v7", other, (part, at) =>
		withCells(part, at, { "0": "0.25" }, axisFingerprint(HOURLY)),
	);

	// Act
	release();
	await dialog.findByRole("alert");
	recover();
	updateSeries("gb", "zonal", "v7", other, (part, at) =>
		withCells(part, at, { "1": "0.5" }, axisFingerprint(HOURLY)),
	);

	// Assert
	const record = await stored();
	expect(record?.values?.generators?.p_max_pu?.["Z2 wind"]).toBeUndefined();
});

test("Escape and Cancel leave the dialog open while its write is pending", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	const release = holdIndexedDbWrites();

	// Act
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));
	fireEvent.keyDown(dialog.getByRole("heading", { name: /^Load/ }), {
		key: "Escape",
	});

	// Assert
	expect(screen.getByRole("dialog", { name: /^Load/ })).toBeVisible();
	expect(dialog.queryByRole("button", { name: "Close" })).toBeNull();
	expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
	release();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
});

test("a refused load raises no 'kept in this tab only' warning, and its alert stays once Load is enabled again", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	refuseIndexedDbWrites();

	// Act
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));
	const alert = await dialog.findByRole("alert");

	// Assert
	await waitFor(() =>
		expect(
			dialog.getByRole("button", { name: "Load into draft" }),
		).toBeEnabled(),
	);
	expect(alert).toBeVisible();
	expect(
		screen.queryByText("This browser would not store your draft."),
	).toBeNull();
});

test("a refused load leaves the Undo of an earlier edit in place", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	useDraftUndo
		.getState()
		.undoable("gb", "zonal", () =>
			updateSeries(
				"gb",
				"zonal",
				"v7",
				{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
				(part, at) =>
					withCells(part, at, { "0": "0.9" }, axisFingerprint(HOURLY)),
			),
		);
	await act(async () => draftsSettled());
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	refuseIndexedDbWrites();

	// Act
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));
	await dialog.findByRole("alert");
	await user.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.557"));
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent(/^0\.5$/));
});

test("the file, columns and fit cannot change while the load's write is pending", async () => {
	// Arrange
	const { user, dialog } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	const release = holdIndexedDbWrites();

	// Act
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	expect(dialog.getByRole("combobox", { name: "Value column" })).toBeDisabled();
	expect(
		dialog.getByRole("radio", { name: "Hold the last value" }),
	).toHaveAttribute("aria-disabled", "true");
	expect(dialog.getByRole("button", { name: "Change" })).toBeDisabled();
	release();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
});

test("Load CSV is off for a draft whose recorded time axis is not the network's", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } } },
		seriesBaseAxis: axisFingerprint(["a", "b"]),
	});

	// Act
	const { panel } = await openPanel();

	// Assert
	expect(
		within(panel).getByRole("button", { name: "Load CSV" }),
	).toBeDisabled();
});

test("a load along another axis than the draft's recorded one is refused and stores nothing", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } } },
		seriesBaseAxis: axisFingerprint(["a", "b"]),
	});
	await openPanel();

	// Act
	const outcome = await loadSeries(
		"gb",
		"zonal",
		"v7",
		{ type: "generators", attribute: "p_max_pu", component: "Z2 wind" },
		[1, 2, 3, 4, 5, 6, 7],
		HOURLY,
	);

	// Assert
	expect(outcome).toBe("changed");
	expect((await stored())?.values).toBeUndefined();
});

test("the file's size reads in the singular for one row and one column", async () => {
	// Arrange
	const { user, dialog } = await openDialog();

	// Act
	await user.upload(chooser(), csv("time,value\n2030-01-01 00:00,0.5"));

	// Assert
	expect(await dialog.findByText("1 row · 2 columns")).toBeVisible();
});

test("the dialog goes when the draft deletes the component it loads into", async () => {
	// Arrange
	const { dialog } = await openDialog();
	expect(dialog.getByText("A series of 7 values")).toBeVisible();

	// Act
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				...draft.entries,
				{
					op: "delete",
					type: "generators",
					name: "Z2 wind",
					cascade: false,
					referrers: [],
				},
			],
		}));
	});

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
});

test("a refused load leaves the Undo of an edit made after it, which takes that edit back, on another series", async () => {
	// Arrange
	const { user, dialog, panel } = await openDialog();
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	const release = holdIndexedDbWrites();
	const recover = refuseIndexedDbWrites();
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));
	act(() => {
		useDraftUndo
			.getState()
			.undoable("gb", "zonal", () =>
				updateSeries(
					"gb",
					"zonal",
					"v7",
					{ type: "generators", attribute: "p_max_pu", component: "Z1 gas" },
					(part, at) =>
						withCells(part, at, { "0": "0.9" }, axisFingerprint(HOURLY)),
				),
			);
	});

	// Act
	release();
	await dialog.findByRole("alert");
	recover();
	await user.click(dialog.getByRole("button", { name: "Cancel" }));
	await waitFor(() => expect(meanOf(panel)).toHaveTextContent("0.5"));
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);

	// Assert
	await act(async () => draftsSettled());
	expect(await stored()).toBeUndefined();
});

const Z2 = { type: "generators", attribute: "p_max_pu", component: "Z2 wind" };

test("a load replayed over another tab's draft on another time axis stores nothing and settles changed", async () => {
	// Arrange
	await openPanel();
	const release = holdIndexedDbWrites();
	const outcome = loadSeries(
		"gb",
		"zonal",
		"v7",
		Z2,
		[1, 2, 3, 4, 5, 6, 7],
		HOURLY,
	);
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } } },
		seriesBaseVersion: "v7",
		seriesBaseAxis: axisFingerprint(["a", "b"]),
	});

	// Act
	release();

	// Assert
	expect(await outcome).toBe("changed");
	expect((await stored())?.values).toBeUndefined();
});

test("a load bound to a create the draft no longer holds stores nothing and settles changed", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z9 new",
				id: "replacement",
				body: { bus: "Z2", p_nom: 10 },
			},
		],
		series: {},
	});
	await open();

	// Act
	const outcome = await loadSeries(
		"gb",
		"zonal",
		"v7",
		{ ...Z2, component: "Z9 new" },
		[1, 2, 3, 4, 5, 6, 7],
		HOURLY,
		"original",
	);

	// Assert
	expect(outcome).toBe("changed");
	expect((await stored())?.values).toBeUndefined();
});

test("a dialog the draft's deletion took away does not come back when the deletion is undone", async () => {
	// Arrange
	await openDialog();
	act(() => {
		useDraftUndo.getState().undoable("gb", "zonal", () => {
			updateDraft("gb", "zonal", "v7", (draft) => ({
				...draft,
				entries: [
					...draft.entries,
					{
						op: "delete",
						type: "generators",
						name: "Z2 wind",
						cascade: false,
						referrers: [],
					},
				],
			}));
			return undefined;
		});
	});
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);

	// Act
	act(() => useDraftUndo.getState().undo("gb", "zonal"));
	await act(async () => draftsSettled());

	// Assert
	expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull();
});

test("a load onto an axis recorded without a digest that differs by its ends stores nothing and settles changed", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [],
		series: { generators: { p_max_pu: { "Z1 gas": { "0": "0.5" } } } },
		seriesBaseVersion: "v7",
		seriesBaseAxis: { count: 7, first: "a", last: "b" },
	});
	await openPanel();

	// Act
	const outcome = await loadSeries(
		"gb",
		"zonal",
		"v7",
		Z2,
		[1, 2, 3, 4, 5, 6, 7],
		HOURLY,
	);

	// Assert
	expect(outcome).toBe("changed");
	expect((await stored())?.values).toBeUndefined();
});

test("a load bound to a saved component stores nothing once the draft creates one of that name", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, KEY, {
		baseVersion: "v7",
		entries: [
			{
				op: "create",
				type: "generators",
				name: "Z8 new",
				id: "replacement",
				body: { bus: "Z8", p_nom: 10 },
			},
		],
		series: {},
	});
	await open();

	// Act
	const outcome = await loadSeries(
		"gb",
		"zonal",
		"v7",
		{ ...Z2, component: "Z8 new" },
		[1, 2, 3, 4, 5, 6, 7],
		HOURLY,
		null,
	);

	// Assert
	expect(outcome).toBe("changed");
	expect((await stored())?.values).toBeUndefined();
});

test("the dialog goes when another tab replaces the component's create, so a load cannot land in the replacement", async () => {
	// Arrange
	await openDialog();

	// Act
	act(() => {
		updateDraft("gb", "zonal", "v7", (draft) => ({
			...draft,
			entries: [
				...draft.entries,
				{
					op: "create",
					type: "generators",
					name: "Z2 wind",
					id: "replacement",
					body: { bus: "Z2", p_nom: 10 },
				},
			],
		}));
	});

	// Assert
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
});

test("a load into a component the draft creates without an id is stored, and Undo takes it back", async () => {
	// Arrange
	const user = userEvent.setup({ applyAccept: false });
	await open();
	act(() => {
		useDraftUndo.getState().undoable("gb", "zonal", () => {
			updateDraft("gb", "zonal", "v7", (draft) => ({
				...draft,
				entries: [
					...draft.entries,
					{
						op: "create",
						type: "generators",
						name: "Z9 new",
						body: { bus: "Z9", p_nom: 10 },
					},
				],
			}));
			return undefined;
		});
	});
	await screen.findByTestId(gridTestId.cell("Z9 new", "name"));
	await user.click(
		within(screen.getByTestId(gridTestId.cell("Z9 new", "p_max_pu"))).getByRole(
			"button",
			{ name: "Add series for p_max_pu of Z9 new" },
		),
	);
	const panel = await screen.findByRole("region", { name: "Z9 new" });
	await user.click(within(panel).getByRole("button", { name: "Load CSV" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Load p_max_pu for Z9 new" }),
	);
	await user.upload(chooser(), csv(THREE_HOURLY));
	await dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});

	// Act
	await user.click(dialog.getByRole("button", { name: "Load into draft" }));

	// Assert
	await waitFor(() =>
		expect(
			screen.queryByRole("dialog", { name: "Load p_max_pu for Z9 new" }),
		).toBeNull(),
	);
	const loaded = await stored();
	expect(
		Array.from(loaded?.values?.generators?.p_max_pu?.["Z9 new"] ?? []),
	).not.toEqual([1, 1, 1, 1, 1, 1, 1]);
	await user.click(
		await screen.findByRole("button", { name: "Undo last edit" }),
	);
	expect(
		Array.from(
			(await stored())?.values?.generators?.p_max_pu?.["Z9 new"] ?? [],
		),
	).toEqual([1, 1, 1, 1, 1, 1, 1]);
});

async function moveTo(
	queryClient: QueryClient,
	version: string,
	timesteps: string[],
	seriesRead = true,
) {
	arrange({
		fields: { generators: FIELDS },
		rows: { generators: GENERATORS },
		series: { generators: { p_max_pu: { "Z2 wind": timesteps.length } } },
		timesteps,
		currentVersion: version,
	});
	server.use(
		getListComponentsMockHandler(() => ({
			version_id: version,
			items: GENERATORS,
			total: GENERATORS.length,
			limit: null,
			offset: 0,
		})),
		getGetNetworkSeriesIndexMockHandler(() => ({
			version_id: version,
			series: { generators: { p_max_pu: { "Z2 wind": timesteps.length } } },
		})),
		getGetNetworkSeriesMockHandler(
			(): NetworkSeries => ({
				version_id: version,
				timesteps,
				series: {
					generators: {
						p_max_pu: { "Z2 wind": timesteps.map(() => 0.5) },
					},
				},
			}),
		),
	);
	if (seriesRead)
		queryClient.setQueryData(
			seriesQueryOptions({
				project: "gb",
				network: "zonal",
				type: "generators",
				attribute: "p_max_pu",
				component: "Z2 wind",
				version,
				steps: timesteps.length,
			}).queryKey,
			{ version_id: version, timesteps, values: timesteps.map(() => 0.5) },
		);
	await act(async () => queryClient.invalidateQueries());
}

async function fitted() {
	const opened = await openDialog();
	await opened.user.upload(chooser(), csv(THREE_HOURLY));
	await opened.dialog.findByRole("heading", {
		name: "Fit to the network's timesteps",
	});
	return opened;
}

const MOVED =
	"The network moved to another version or time axis, so the file was cleared. Choose it again.";

const CLOSED =
	"The network moved to another version, so Load CSV was closed. Open it again.";

test("a move to another version closes Load CSV in the panel and says so, so the file is not loaded unseen", async () => {
	// Arrange
	const { queryClient } = await fitted();

	// Act
	await moveTo(queryClient, "v8", HOURLY);

	// Assert
	expect(await screen.findByText(CLOSED)).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
});

test("the dialog's own reset clears a file when the axis it was read on changes under it", async () => {
	// Arrange
	const { dialog, queryClient } = await fitted();
	const shifted = HOURLY.map((label, index) =>
		index === 3 ? "2030-01-01 03:30" : label,
	);

	// Act
	await moveTo(queryClient, "v7", shifted);

	// Assert
	expect(await dialog.findByText(MOVED)).toBeVisible();
	expect(dialog.queryByText("wind.csv")).toBeNull();
	expect(
		dialog.getByRole("button", { name: "Load into draft" }),
	).toBeDisabled();
});

test("the same version read again keeps the file", async () => {
	// Arrange
	const { dialog, queryClient } = await fitted();

	// Act
	await act(async () => queryClient.invalidateQueries());
	await act(async () => queryClient.refetchQueries());

	// Assert
	expect(dialog.getByText("wind.csv")).toBeVisible();
	expect(dialog.queryByText(MOVED)).toBeNull();
	expect(dialog.getByRole("button", { name: "Load into draft" })).toBeEnabled();
});

test("a move to a version the panel has not read yet closes Load CSV and says so", async () => {
	// Arrange
	const { queryClient } = await fitted();

	// Act
	await moveTo(queryClient, "v8", HOURLY, false);

	// Assert
	expect(await screen.findByText(CLOSED)).toBeVisible();
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: /^Load/ })).toBeNull(),
	);
});
