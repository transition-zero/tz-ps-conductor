import { getListComponentsMockHandler } from "@tz-ps-conductor/sdk/generated/components/components.msw";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import { getGetNetworkSeriesIndexMockHandler } from "@tz-ps-conductor/sdk/generated/networks/networks.msw";
import { HttpResponse, http } from "msw";
import { expect, test } from "vitest";
import {
	readSeriesDraft,
	writeSeriesDraft,
} from "#/features/components/draft/store";
import { gridTestId } from "#/lib/data-grid/testing";
import { captureDownloads } from "#/test/download";
import { component, componentPage } from "#/test/fixtures";
import { renderComponentGrid } from "#/test/networks";
import { problemResponse } from "#/test/problem";
import { screen, userEvent, waitFor, within } from "#/test/render";
import {
	arrangeSeries,
	LABELS,
	openSheet,
	serveSeries,
	stat,
} from "#/test/series";
import { server } from "#/test/server";
import { startUserpilot } from "#/test/usage-events";
import { SERIES_WINDOW } from "./series-read";

const downloads = captureDownloads();

test("the series chip opens a sheet with the series' statistics, read in windows at one version", async () => {
	// Arrange
	const length = SERIES_WINDOW + 3;
	const values: ExtendedFloat[] = Array.from({ length }, (_, index) =>
		index % 2 === 0 ? 0.25 : 0.75,
	);
	values[1] = "NaN";
	values[length - 1] = "Infinity";
	values[length - 2] = "-Infinity";
	values[2] = 0.05;
	values[3] = 0.95;
	const labels = Array.from({ length }, (_, index) => `t${index}`);
	arrangeSeries({
		series: { generators: { p_max_pu: { "ES1-solar": length } } },
		timesteps: labels,
	});
	const reads = serveSeries(values, labels);
	const finite = values.filter(
		(value): value is number => typeof value === "number",
	);
	const mean = finite.reduce((sum, value) => sum + value, 0) / finite.length;

	// Act
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");

	// Assert
	expect(sheet.getByRole("heading", { name: /ES1-solar/ })).toHaveTextContent(
		"ES1-solar · p_max_pu",
	);
	expect(sheet.getByText(/Unit: per unit\./)).toBeInTheDocument();
	await waitFor(() =>
		expect(stat(sheet, "Length")).toHaveTextContent(
			new Intl.NumberFormat("en-GB").format(length),
		),
	);
	expect(stat(sheet, "Min")).toHaveTextContent("0.05");
	expect(stat(sheet, "Max")).toHaveTextContent("0.95");
	expect(stat(sheet, "Mean")).toHaveTextContent(
		new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 }).format(mean),
	);
	expect(stat(sheet, "NaN")).toHaveTextContent("1");
	expect(stat(sheet, "±Infinity")).toHaveTextContent("2");
	expect(reads).toEqual([
		{ offset: "0", limit: String(SERIES_WINDOW), version: null },
		{
			offset: String(SERIES_WINDOW),
			limit: String(SERIES_WINDOW),
			version: "v-7",
		},
	]);
});

test("the sheet's description reads the unit and the timestep sentence only", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);

	// Act
	await openSheet("Open the p_max_pu series of ES1-solar");

	// Assert
	expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
		/^Unit: per unit\. One value per timestep of [^.]+\.$/,
	);
});

test("an input series on the current version opens the editable panel, read at the latest version and not marked read-only", async () => {
	// Arrange
	arrangeSeries();
	const reads = serveSeries([0.5, 0.6, 0.7], LABELS);

	// Act
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");

	// Assert
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	expect(reads.map(({ version }) => version)).toEqual([null]);
	expect(sheet.queryByText("Read-only")).toBeNull();
	for (const name of ["Load CSV", "Copy another", "Remove series", "Done"]) {
		expect(sheet.getByRole("button", { name })).toBeEnabled();
	}
	for (const name of [
		/^Download template/,
		/^Upload for all/,
		/^Download all/,
	]) {
		expect(sheet.queryByRole("button", { name })).toBeNull();
	}
	expect(sheet.queryByRole("link", { name: /in grid$/ })).toBeNull();
});

test("a paste into the sheet that misses a timestep opens Load from CSV with the pasted rows", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));

	// Act
	await userEvent.paste(
		[
			"time\tpv",
			...LABELS.slice(0, 2).map((label, index) => `${label}\t${index}`),
		].join("\n"),
	);

	// Assert
	const dialog = within(await screen.findByRole("dialog", { name: /^Load / }));
	expect(
		await dialog.findByRole("button", { name: "Load 3 values" }),
	).toBeEnabled();
});

test("Copy all's rows pasted back into the sheet replace the series in the draft, with no dialog", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));

	// Act
	await userEvent.paste(
		[
			"Timestep\tp_max_pu",
			...LABELS.map((label, index) => `${label}\t0.${index + 1}`),
		].join("\n"),
	);

	// Assert
	expect(
		await screen.findByText("Pasted 3 changed values into the draft."),
	).toBeInTheDocument();
	expect(
		sheet.getByTestId(gridTestId.cell("2", "ES1-solar")),
	).toHaveTextContent("0.3");
	expect(sheet.getByTestId(gridTestId.cell("2", "ES1-solar"))).toHaveClass(
		"font-semibold",
	);
	expect(screen.queryByRole("dialog", { name: /^Load / })).toBeNull();
});

test("Copy all pasted back into the sheet changes nothing", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const user = userEvent.setup();
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	await user.click(sheet.getByRole("button", { name: "Copy all" }));

	// Act
	await user.paste(await navigator.clipboard.readText());

	// Assert
	expect(
		await screen.findByText("The pasted values match the series."),
	).toBeInTheDocument();
});

test("a paste made with the sheet itself focused, after a click on no control, reaches the sheet", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	const popup = screen.getByRole("dialog", { name: /ES1-solar/ });
	popup.focus();

	// Act
	await userEvent.paste("0.1\n0.2\n0.3");

	// Assert
	expect(
		await screen.findByText("Pasted 3 changed values into the draft."),
	).toBeInTheDocument();
});

test("a paste waiting on the save-or-discard question is dropped when it is cancelled", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	await userEvent.paste("0.1\n0.2\n0.3");
	await screen.findByText("Pasted 3 changed values into the draft.");
	await userEvent.paste(
		[
			"time\tpv",
			...LABELS.slice(0, 2).map((label, index) => `${label}\t${index}`),
		].join("\n"),
	);
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Cancel",
		}),
	);

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Load CSV" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Discard edits",
		}),
	);

	// Assert
	const dialog = within(await screen.findByRole("dialog", { name: /^Load / }));
	expect(dialog.getByRole("button", { name: "Load 3 values" })).toBeDisabled();
});

test("a paste with a Timestep cell focused reaches the sheet", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	await userEvent.click(sheet.getByTestId(gridTestId.cell("0", "timestep")));

	// Act
	await userEvent.paste("0.1\n0.2\n0.3");

	// Assert
	expect(
		await screen.findByText("Pasted 3 changed values into the draft."),
	).toBeInTheDocument();
	expect(
		sheet.getByTestId(gridTestId.cell("0", "ES1-solar")),
	).toHaveTextContent("0.1");
});

test("a paste into a sheet whose series cannot be read opens no Load dialog", async () => {
	// Arrange
	arrangeSeries();
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			() => new HttpResponse(null, { status: 500 }),
		),
	);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() =>
		expect(sheet.getByRole("button", { name: "Load CSV" })).toBeDisabled(),
	);

	// Act
	await userEvent.paste("0.1\n0.2\n0.3");

	// Assert
	expect(screen.queryByRole("dialog", { name: /^Load / })).toBeNull();
	expect(screen.queryByText(/into the draft\.$/)).toBeNull();
});

test("one pasted column with a value for every timestep replaces the series in the draft, with no dialog", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));

	// Act
	await userEvent.paste("0.1\n0.2\n0.3");

	// Assert
	expect(
		await screen.findByText("Pasted 3 changed values into the draft."),
	).toBeInTheDocument();
	expect(
		sheet.getByTestId(gridTestId.cell("0", "ES1-solar")),
	).toHaveTextContent("0.1");
});

test("Copy all in the sheet copies every timestep's label beside its value", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const user = userEvent.setup();
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));

	// Act
	await user.click(sheet.getByRole("button", { name: "Copy all" }));

	// Assert
	const rows = (await navigator.clipboard.readText()).split("\n");
	expect(rows).toHaveLength(4);
	expect(rows.slice(1).map((row) => row.split("\t"))).toEqual(
		LABELS.map((label, index) => [label, ["0.5", "0.6", "0.7"][index]]),
	);
});

test("a duplicate of a row that holds a series holds a copy of it", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	await renderComponentGrid();
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).getByRole("button", { name: "Duplicate ES1-solar" }),
	);
	const form = within(
		await screen.findByRole("dialog", { name: "Duplicate ES1-solar" }),
	);
	const add = form.getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await userEvent.click(add);

	// Assert
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Open the p_max_pu series of ES1-solar 2",
		}),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: /ES1-solar 2/ }),
	);
	await waitFor(() =>
		expect(
			sheet.getByTestId(gridTestId.cell("2", "ES1-solar 2")),
		).toHaveTextContent("0.7"),
	);
	expect(stat(sheet, "Length")).toHaveTextContent("3");
});

test("a duplicate of a row whose series only the draft's cell edits made holds a copy of it", async () => {
	// Arrange
	arrangeSeries();
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-ccgt",
			() => problemResponse(404, "series-not-found", "No such series."),
		),
	);
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-ccgt": { 0: "0.9" } } } },
	});
	await renderComponentGrid();
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-ccgt", "actions")),
		).getByRole("button", { name: "Duplicate ES1-ccgt" }),
	);
	const form = within(
		await screen.findByRole("dialog", { name: "Duplicate ES1-ccgt" }),
	);
	const add = form.getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await userEvent.click(add);

	// Assert
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Open the p_max_pu series of ES1-ccgt 2",
		}),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: /ES1-ccgt 2/ }),
	);
	await waitFor(() =>
		expect(
			sheet.getByTestId(gridTestId.cell("0", "ES1-ccgt 2")),
		).toHaveTextContent("0.9"),
	);
	expect(stat(sheet, "Length")).toHaveTextContent("3");
});

test("a duplicate keeps the series that read when another cannot be read, and names that one", async () => {
	// Arrange
	arrangeSeries({
		series: {
			generators: { p_max_pu: { "ES1-solar": 3 }, p_set: { "ES1-solar": 3 } },
		},
	});
	serveSeries([0.5, 0.6, 0.7], LABELS);
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_set/ES1-solar",
			() => new HttpResponse(null, { status: 500 }),
		),
	);
	await renderComponentGrid();
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).getByRole("button", { name: "Duplicate ES1-solar" }),
	);
	const form = within(
		await screen.findByRole("dialog", { name: "Duplicate ES1-solar" }),
	);
	expect(
		await form.findByText(/^Series could not be copied: P Set\.$/),
	).toBeInTheDocument();

	// Act
	await userEvent.click(form.getByRole("button", { name: "Add to draft" }));

	// Assert
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Open the p_max_pu series of ES1-solar 2",
		}),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: /ES1-solar 2/ }),
	);
	await waitFor(() =>
		expect(
			sheet.getByTestId(gridTestId.cell("2", "ES1-solar 2")),
		).toHaveTextContent("0.7"),
	);
});

test("a duplicate opened before the series index arrives waits for it, then copies the saved series with its edits", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		getGetNetworkSeriesIndexMockHandler(async () => {
			await held;
			return {
				version_id: "v-7",
				series: { generators: { p_max_pu: { "ES1-solar": 3 } } },
			};
		}),
	);
	writeSeriesDraft("Iberia 2035", "iberia-base", {
		baseVersion: "v-7",
		changes: { generators: { p_max_pu: { "ES1-solar": { 0: "0.9" } } } },
	});
	await renderComponentGrid();
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).getByRole("button", { name: "Duplicate ES1-solar" }),
	);
	const form = within(
		await screen.findByRole("dialog", { name: "Duplicate ES1-solar" }),
	);
	const add = form.getByRole("button", { name: "Add to draft" });
	expect(add).toBeDisabled();

	// Act
	release();
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);

	// Assert
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Open the p_max_pu series of ES1-solar 2",
		}),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: /ES1-solar 2/ }),
	);
	await waitFor(() =>
		expect(
			sheet.getByTestId(gridTestId.cell("2", "ES1-solar 2")),
		).toHaveTextContent("0.7"),
	);
	expect(
		sheet.getByTestId(gridTestId.cell("0", "ES1-solar 2")),
	).toHaveTextContent("0.9");
});

test("a duplicate made after a save copies the saved series, not the one a closed sheet left in the cache", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const { queryClient } = await renderComponentGrid();
	await userEvent.click(
		await within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "p_max_pu")),
		).findByRole("button", { name: "Open the p_max_pu series of ES1-solar" }),
	);
	const opened = within(await screen.findByRole("dialog"));
	await waitFor(() => expect(stat(opened, "Length")).toHaveTextContent("3"));
	await userEvent.click(opened.getByRole("button", { name: "Done" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	serveSeries([0.1, 0.2, 0.3], LABELS);
	await queryClient.invalidateQueries();
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).getByRole("button", { name: "Duplicate ES1-solar" }),
	);
	const form = within(
		await screen.findByRole("dialog", { name: "Duplicate ES1-solar" }),
	);
	const add = form.getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());

	// Act
	await userEvent.click(add);

	// Assert
	await userEvent.click(
		await screen.findByRole("button", {
			name: "Open the p_max_pu series of ES1-solar 2",
		}),
	);
	const sheet = within(
		await screen.findByRole("dialog", { name: /ES1-solar 2/ }),
	);
	await waitFor(() =>
		expect(
			sheet.getByTestId(gridTestId.cell("0", "ES1-solar 2")),
		).toHaveTextContent("0.1"),
	);
});

test("a duplicate made when the series index cannot be read copies each series the server holds", async () => {
	// Arrange
	arrangeSeries();
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/:type/:attribute/:component",
			() => problemResponse(404, "series-not-found", "No such series."),
		),
	);
	serveSeries([0.5, 0.6, 0.7], LABELS);
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series\\:index",
			() => new HttpResponse(null, { status: 500 }),
		),
	);
	await renderComponentGrid();
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).getByRole("button", { name: "Duplicate ES1-solar" }),
	);
	const form = within(
		await screen.findByRole("dialog", { name: "Duplicate ES1-solar" }),
	);
	const add = form.getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	expect(form.queryByText(/could not be copied/)).toBeNull();

	// Act
	await userEvent.click(add);

	// Assert
	await waitFor(() =>
		expect(
			Object.keys(
				readSeriesDraft("Iberia 2035", "iberia-base")?.draft?.values
					?.generators ?? {},
			),
		).toEqual(["p_max_pu"]),
	);
	expect(
		readSeriesDraft("Iberia 2035", "iberia-base")?.draft?.values?.generators
			?.p_max_pu?.["ES1-solar 2"],
	).toBeDefined();
});

test("a duplicate's field given a value while its series is read takes that value, not the series", async () => {
	// Arrange
	arrangeSeries();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			async () => {
				await held;
				return HttpResponse.json({
					version_id: "v-7",
					timesteps: LABELS,
					values: [0.5, 0.6, 0.7],
				});
			},
		),
	);
	await renderComponentGrid();
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).getByRole("button", { name: "Duplicate ES1-solar" }),
	);
	const form = within(
		await screen.findByRole("dialog", { name: "Duplicate ES1-solar" }),
	);
	await userEvent.type(
		await form.findByRole("textbox", { name: /^P Max Pu/ }),
		"0.3",
	);

	// Act
	release();
	const add = form.getByRole("button", { name: "Add to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(
		readSeriesDraft("Iberia 2035", "iberia-base")?.draft?.values?.generators
			?.p_max_pu?.["ES1-solar 2"],
	).toBeUndefined();
});

test("a duplicate's field whose separate values are all cleared while its series is read takes no series", async () => {
	// Arrange
	arrangeSeries();
	server.use(
		getListComponentsMockHandler(
			componentPage([
				component("Generator", "ES1-solar", { bus: "ES1", p_max_pu: 0.8 }),
			]),
		),
	);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	server.use(
		http.get(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			async () => {
				await held;
				return HttpResponse.json({
					version_id: "v-7",
					timesteps: LABELS,
					values: [0.5, 0.6, 0.7],
				});
			},
		),
	);
	await renderComponentGrid();
	await userEvent.click(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-solar", "actions")),
		).getByRole("button", { name: "Duplicate ES1-solar" }),
	);
	const form = within(
		await screen.findByRole("dialog", { name: "Duplicate ES1-solar" }),
	);
	await userEvent.click(form.getByRole("button", { name: "Add another name" }));
	const second = form.getByRole("textbox", { name: "Name 2" });
	await userEvent.clear(second);
	await userEvent.type(second, "ES1-solar 3");
	await userEvent.click(
		form.getByRole("button", { name: "Separate values for P Max Pu" }),
	);
	for (const name of ["ES1-solar 2", "ES1-solar 3"]) {
		await userEvent.clear(
			form.getByRole("textbox", { name: `P Max Pu for ${name}` }),
		);
	}

	// Act
	release();
	const add = form.getByRole("button", { name: "Add 2 generators to draft" });
	await waitFor(() => expect(add).toBeEnabled());
	await userEvent.click(add);

	// Assert
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(
		readSeriesDraft("Iberia 2035", "iberia-base")?.draft?.values?.generators
			?.p_max_pu,
	).toBeUndefined();
});

test("a held series is drawn as a chart in the sheet", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);

	// Act
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");

	// Assert
	expect(
		await sheet.findByRole("img", { name: "p_max_pu of ES1-solar over time" }),
	).toBeInTheDocument();
});

test("an optional field with no series opens the sheet from + Series, saying none is held and what it falls back to", async () => {
	// Arrange
	arrangeSeries();

	// Act
	const sheet = await openSheet("Add series for p_max_pu of ES1-ccgt");

	// Assert
	expect(sheet.getByText("No series held.")).toBeInTheDocument();
	expect(
		sheet.getByText(/Without a series, p_max_pu falls back to/),
	).toHaveTextContent(
		"Without a series, p_max_pu falls back to 1 (the default).",
	);
	expect(
		sheet.queryByText("Length", { selector: "dt" }),
	).not.toBeInTheDocument();
	expect(
		sheet.queryByRole("button", { name: "Remove series" }),
	).not.toBeInTheDocument();
});

test("Download CSV template saves the timesteps under the series header, with no values, for a field with no series", async () => {
	// Arrange
	arrangeSeries();
	const sheet = await openSheet("Add series for p_max_pu of ES1-ccgt");

	// Act
	await userEvent.click(
		sheet.getByRole("button", { name: "Download CSV template" }),
	);

	// Assert
	expect(downloads.map(({ fileName }) => fileName)).toEqual([
		"ES1-ccgt-p_max_pu.csv",
	]);
	expect(await downloads[0]?.text).toBe(
		[
			"timestep,p_max_pu [per unit]",
			...LABELS.map((label) => `${label},`),
		].join("\r\n"),
	);
});

test("a field that holds a series offers no CSV template", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);

	// Act
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");

	// Assert
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	expect(
		sheet.queryByRole("button", { name: "Download CSV template" }),
	).toBeNull();
});

test("the static value a component sets is the one its series falls back to", async () => {
	// Arrange
	arrangeSeries();

	// Act
	const sheet = await openSheet("Add series for p_set of ES1-ccgt");

	// Assert
	expect(
		sheet.getByText(/Without a series, p_set falls back to/),
	).toHaveTextContent("Without a series, p_set falls back to 300.");
});

test("a field that takes no series offers no way into the sheet", async () => {
	// Arrange
	arrangeSeries();

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_max_pu"));
	expect(
		within(
			screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_max_pu")),
		).getByRole("button", { name: "Add series for p_max_pu of ES1-ccgt" }),
	).toBeInTheDocument();
	expect(
		within(screen.getByTestId(gridTestId.cell("ES1-ccgt", "bus"))).queryByRole(
			"button",
			{ name: /series/ },
		),
	).not.toBeInTheDocument();
	expect(
		within(
			screen.getByTestId(gridTestId.cell("ES1-ccgt", "p_nom")),
		).queryByRole("button", { name: /series/ }),
	).not.toBeInTheDocument();
});

test("a component the draft deletes offers no way into the sheet", async () => {
	// Arrange
	arrangeSeries();
	localStorage.setItem(
		"composer.draft.Iberia 2035/iberia-base",
		JSON.stringify({
			baseVersion: "v-7",
			entries: [
				{
					op: "delete",
					type: "generators",
					name: "ES1-ccgt",
					cascade: false,
					referrers: [],
				},
			],
		}),
	);

	// Act
	await renderComponentGrid();

	// Assert
	await screen.findByTestId(gridTestId.cell("ES1-solar", "p_set"));
	expect(
		within(screen.getByTestId(gridTestId.cell("ES1-solar", "p_set"))).getByRole(
			"button",
			{ name: "Add series for p_set of ES1-solar" },
		),
	).toBeInTheDocument();
	expect(
		within(
			await screen.findByTestId(gridTestId.cell("ES1-ccgt", "p_set")),
		).queryByRole("button", { name: /series/ }),
	).not.toBeInTheDocument();
});

test("Download CSV saves the series under a header naming the attribute and its unit", async () => {
	// Arrange
	arrangeSeries();
	serveSeries([0.5, "NaN", 1], LABELS);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "More" }));
	await userEvent.click(
		await screen.findByRole("menuitem", { name: "Download CSV" }),
	);

	// Assert
	expect(downloads.map(({ fileName }) => fileName)).toEqual([
		"ES1-solar-p_max_pu.csv",
	]);
	expect(await downloads[0]?.text).toBe(
		[
			"timestep,p_max_pu [per unit]",
			"2030-01-01T00:00,0.5",
			"2030-01-01T01:00,NaN",
			"2030-01-01T02:00,1",
		].join("\r\n"),
	);
});

test("Remove series asks first, then sends DELETE with If-Match and refreshes the grid's series", async () => {
	// Arrange
	const reads = arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	const deletes: (string | null)[] = [];
	server.use(
		http.delete(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			({ request }) => {
				deletes.push(request.headers.get("If-Match"));
				return HttpResponse.json({
					version_id: "v-8",
					version_number: 8,
					title: "remove series",
					created_at: "2026-10-11T09:00:00Z",
					parent_version_id: "v-7",
					authoring_run_id: null,
					restored_from: null,
					copied_from: null,
				});
			},
		),
	);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	const indexReads = reads.index;

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Remove series" }));
	const confirm = within(await screen.findByRole("alertdialog"));
	expect(deletes).toEqual([]);
	await userEvent.click(confirm.getByRole("button", { name: "Remove series" }));

	// Assert
	expect(
		await screen.findByText("Removed the p_max_pu series of ES1-solar."),
	).toBeInTheDocument();
	expect(deletes).toEqual(['"v-7"']);
	expect(reads.index).toBeGreaterThan(indexReads);
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
	);
});

test("a refused removal says why and keeps the sheet open", async () => {
	// Arrange
	const reads = arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	server.use(
		http.delete(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			() =>
				problemResponse(
					412,
					"precondition-failed",
					"The network changed since version v-7.",
				),
		),
	);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));
	const indexReads = reads.index;

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Remove series" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Remove series",
		}),
	);

	// Assert
	expect(
		await screen.findByText("The network changed since version v-7."),
	).toBeInTheDocument();
	await waitFor(() => expect(reads.index).toBeGreaterThan(indexReads));
	expect(screen.getByRole("dialog")).toBeInTheDocument();
});

test("Remove series sends series_edited once, with the component type", async () => {
	// Arrange
	const track = startUserpilot();
	arrangeSeries();
	serveSeries([0.5, 0.6, 0.7], LABELS);
	server.use(
		http.delete(
			"*/projects/:project/networks/:name/series/generators/p_max_pu/ES1-solar",
			() =>
				HttpResponse.json({
					version_id: "v-8",
					version_number: 8,
					title: "remove series",
					created_at: "2026-10-11T09:00:00Z",
					parent_version_id: "v-7",
					authoring_run_id: null,
					restored_from: null,
					copied_from: null,
				}),
		),
	);
	const sheet = await openSheet("Open the p_max_pu series of ES1-solar");
	await waitFor(() => expect(stat(sheet, "Length")).toHaveTextContent("3"));

	// Act
	await userEvent.click(sheet.getByRole("button", { name: "Remove series" }));
	await userEvent.click(
		within(await screen.findByRole("alertdialog")).getByRole("button", {
			name: "Remove series",
		}),
	);

	// Assert
	await screen.findByText("Removed the p_max_pu series of ES1-solar.");
	expect(track).toHaveBeenCalledTimes(1);
	expect(track).toHaveBeenCalledWith("series_edited", {
		component_type: "generators",
	});
});
