import { createRequire } from "node:module";
import {
	type APIRequestContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";

test.describe.configure({ timeout: 60_000 });
test.use({
	viewport: { width: 1440, height: 900 },
	locale: "en-US",
	// Chromium orders a date-time input's fields by its own language, not by `locale`.
	launchOptions: { args: ["--lang=en-US"] },
});

const AXE_SOURCE = createRequire(import.meta.url).resolve(
	"axe-core/axe.min.js",
);

const HOURS = Array.from(
	{ length: 24 },
	(_, hour) => `2030-01-01T${String(hour).padStart(2, "0")}:00`,
);

const WIND = HOURS.map((_, hour) => Math.round((hour / 23) * 100) / 100);

// A component with a series holds no static value, so Z2 wind has none and falls back to
// the default.
const GAS_STATIC = 0.75;
const P_MAX_PU_DEFAULT = 1;

async function networkWithSeries(request: APIRequestContext) {
	const project = `series-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
	const ok = async (response: ReturnType<APIRequestContext["post"]>) =>
		expect(await response).toBeOK();
	await ok(request.post("/api/projects", { data: { name: project } }));
	await ok(
		request.post(`/api/projects/${project}/networks`, {
			data: { name: "zonal", framework: "PyPSA", timesteps: HOURS },
		}),
	);
	const api = `/api/projects/${project}/networks/zonal`;
	await ok(
		request.post(`${api}/components:batch`, {
			data: {
				title: "Seed",
				operations: [
					{ op: "create", type: "buses", name: "Z1", body: {} },
					{
						op: "create",
						type: "generators",
						name: "Z1 gas",
						body: { bus: "Z1", p_nom: 1600, p_max_pu: GAS_STATIC },
					},
					{
						op: "create",
						type: "generators",
						name: "Z2 wind",
						body: { bus: "Z1", p_nom: 900 },
					},
				],
			},
		}),
	);
	await ok(writeSeries(request, api, "Z2 wind", WIND));
	return { base: `/projects/${project}/networks/zonal`, api };
}

async function addGenerators(
	request: APIRequestContext,
	api: string,
	names: readonly string[],
) {
	await expect(
		request.post(`${api}/components:batch`, {
			data: {
				title: "More generators",
				operations: names.map((name) => ({
					op: "create",
					type: "generators",
					name,
					body: { bus: "Z1", p_nom: 100 },
				})),
			},
		}),
	).resolves.toBeOK();
}

const writeSeries = (
	request: APIRequestContext,
	api: string,
	component: string,
	values: readonly number[],
) =>
	request.put(`${api}/series/generators/p_max_pu/${component}`, {
		data: { values },
	});

async function latestVersion(request: APIRequestContext, api: string) {
	const response = await request.get(`${api}/versions`);
	await expect(response).toBeOK();
	const { items } = (await response.json()) as {
		items: { version_number: number }[];
	};
	return Math.max(...items.map((version) => version.version_number));
}

async function versionIdOf(
	request: APIRequestContext,
	api: string,
	number: number,
) {
	const response = await request.get(`${api}/versions`);
	await expect(response).toBeOK();
	const { items } = (await response.json()) as {
		items: { version_id: string; version_number: number }[];
	};
	const found = items.find((version) => version.version_number === number);
	if (found === undefined) throw new Error(`no version ${number}`);
	return found.version_id;
}

async function savedSeries(
	request: APIRequestContext,
	api: string,
	component: string,
	number?: number,
) {
	const version = await versionIdOf(
		request,
		api,
		number ?? (await latestVersion(request, api)),
	);
	const response = await request.get(`${api}/series`, {
		params: {
			type: "generators",
			attribute: "p_max_pu",
			component,
			version,
		},
	});
	await expect(response).toBeOK();
	const { series } = (await response.json()) as {
		series: {
			generators?: { p_max_pu?: Record<string, number[] | undefined> };
		};
	};
	return series.generators?.p_max_pu?.[component];
}

async function expectSaved(
	request: APIRequestContext,
	api: string,
	component: string,
	values: readonly number[] | undefined,
	number?: number,
) {
	expect(
		await savedSeries(request, api, component, number),
		`the saved p_max_pu of ${component}`,
	).toEqual(values);
}

const csvOf = (values: readonly number[]) =>
	[
		"time,value",
		...HOURS.map((hour, at) => `${hour.replace("T", " ")},${values[at]}`),
	].join("\n");

const cellOf = (scope: Locator | Page, row: string, column: string) =>
	scope.locator(`[row-id="${row}"] [col-id="${column}"]`);

async function nameContains(page: Page, text: string) {
	await page.getByRole("button", { name: "Add filter" }).click();
	await page.getByRole("menuitem", { name: "Name contains" }).click();
	await page.getByRole("textbox", { name: "Name contains" }).fill(text);
}

const chipOf = (page: Page, component: string) =>
	cellOf(page, component, "p_max_pu").getByRole("button", {
		name: /^Series · [\d,]+ steps$/,
	});

// A component the draft adds is known to the grid by its create's id until it is saved.
async function addedChipOf(page: Page, component: string) {
	const row = await page
		.locator('[col-id="name"]')
		.getByTitle(component, { exact: true })
		.locator("xpath=ancestor::*[@row-id][1]")
		.getAttribute("row-id");
	return chipOf(page, row ?? component);
}

const panelOf = (page: Page, component: string) =>
	page.getByRole("region", { name: component });

const valueAt = (panel: Locator, step: number) =>
	cellOf(panel, String(step), "value");

async function expectValuesShown(panel: Locator) {
	await expect(
		panel.getByRole("grid", { name: "Values of p_max_pu" }),
	).toBeVisible();
	await expect(valueAt(panel, 0)).not.toBeEmpty();
}

async function openPanel(page: Page, component: string) {
	await chipOf(page, component).click();
	const panel = panelOf(page, component);
	await expectValuesShown(panel);
	return panel;
}

async function expectValues(panel: Locator, values: readonly number[]) {
	for (const step of [0, 1, 2])
		await expect(valueAt(panel, step)).toHaveText(String(values[step]));
}

// The grid draws only the rows near its view, so the last hour is checked from there.
async function expectEveryHour(panel: Locator, text: string) {
	for (const step of [0, 1, 12])
		await expect(valueAt(panel, step)).toHaveText(text);
	await valueAt(panel, 0).click();
	await panel.page().keyboard.press("ControlOrMeta+ArrowDown");
	await expect(valueAt(panel, HOURS.length - 1)).toHaveText(text);
	await panel.page().keyboard.press("ControlOrMeta+ArrowUp");
}

async function typeGridValue(
	page: Page,
	component: string,
	column: string,
	text: string,
) {
	await cellOf(page, component, column).dblclick();
	const input = page.locator(".ag-popup-editor").getByRole("textbox");
	await input.fill(text);
	await input.press("Enter");
}

const columnHeader = (page: Page, column: string) =>
	page.locator(`.ag-header-cell[col-id="${column}"]`);

const followSeriesCount = (page: Page, column: string, count: string) =>
	columnHeader(page, column).getByRole("link", { name: count }).click();

const hoverCard = (page: Page) => page.locator("[data-slot=series-card]");

const cardStat = (card: Locator, name: string) =>
	card
		.locator("div")
		.filter({ has: card.page().getByText(name, { exact: true }) })
		.last()
		.getByRole("definition");

const addSeriesButton = (page: Page, component: string) =>
	cellOf(page, component, "p_max_pu").getByRole("button", {
		name: `Add series for p_max_pu of ${component}`,
	});

// A cell with no series shows its static value, and on hover offers Add series where a
// series would show its chip.
async function expectStatic(page: Page, component: string, value: string) {
	const cell = cellOf(page, component, "p_max_pu");
	await expect(chipOf(page, component)).toHaveCount(0);
	await cell.hover();
	await expect(addSeriesButton(page, component)).toBeAttached();
	await expect(cell).toHaveText(
		new RegExp(`(?<![\\d.])${value.replace(".", "\\.")}$`),
	);
}

async function addSeries(page: Page, component: string) {
	await cellOf(page, component, "p_max_pu").hover();
	await addSeriesButton(page, component).click();
	const panel = panelOf(page, component);
	await expectValuesShown(panel);
	return panel;
}

// Opens Copy from… in `panel`, which offers `source` first.
async function openCopyFrom(page: Page, panel: Locator, source: string) {
	await panel.getByRole("button", { name: "Copy from…" }).click();
	const dialog = page.getByRole("dialog", { name: "Copy from another series" });
	await expect(
		dialog.getByRole("combobox", { name: "Component", exact: true }),
	).toHaveText(new RegExp(source));
	await expect(copyButton(dialog)).toBeEnabled();
	return dialog;
}

const copyButton = (dialog: Locator) =>
	dialog.getByRole("button", { name: "Copy into the draft" });

async function copyInto(dialog: Locator) {
	await copyButton(dialog).click();
	await expect(dialog).toBeHidden();
}

async function removeSeries(page: Page, panel: Locator, component: string) {
	await panel
		.getByRole("button", { name: "Remove series", exact: true })
		.click();
	const confirm = page.getByRole("dialog", {
		name: `Remove the p_max_pu series of ${component}?`,
	});
	await confirm.getByRole("button", { name: "Remove series" }).click();
	await expect(confirm).toBeHidden();
	await expect(panel).toBeHidden();
}

async function typeValue(
	page: Page,
	panel: Locator,
	step: number,
	text: string,
) {
	await valueAt(panel, step).dblclick();
	const input = page.getByRole("textbox", { name: /^p_max_pu at / });
	await input.fill(text);
	await input.press("Enter");
	await expect(valueAt(panel, step)).toHaveText(
		new RegExp(`^${text.replace(".", "\\.")}\\s*Edited in your draft$`),
	);
}

// A second page reads the draft back from IndexedDB, so its banner shows only what the
// store wrote; the first page shows an edit before the write lands.
async function expectStored(page: Page, banner: RegExp) {
	const other = await page.context().newPage();
	await other.goto(page.url());
	await expect(
		other.getByRole("banner").getByRole("button", { name: banner }),
	).toBeVisible();
	await other.close();
}

const DRAFT_OF_ONE = /^V\d+ · Draft · 1 change, open versions$/;

// A saved version's chip reads its number and its save message.
const savedAs = (number: number) =>
	new RegExp(`^V${number} · (?!Draft|Stale).+, open versions$`);

async function saveVersion(
	page: Page,
	request: APIRequestContext,
	api: string,
	{ accessible = false } = {},
) {
	const next = (await latestVersion(request, api)) + 1;
	await page.getByRole("button", { name: "Save version" }).click();
	const save = page.getByRole("dialog", { name: "Save a new version" });
	if (accessible) await expectAccessible(page, save);
	await save.getByRole("button", { name: `Save v${next}` }).click();
	await expect(save).toBeHidden();
	await expect(page.getByText(`Saved v${next}`)).toBeVisible();
	await expectStored(page, savedAs(next));
}

async function chooseFile(
	page: Page,
	dialog: Locator,
	name: string,
	text: string,
) {
	const chooser = page.waitForEvent("filechooser");
	await dialog.getByRole("button", { name: "Choose a file" }).click();
	await (await chooser).setFiles({
		name,
		mimeType: "text/csv",
		buffer: Buffer.from(text),
	});
}

async function loadInto(dialog: Locator, name = "Load into draft") {
	const load = dialog.getByRole("button", { name });
	await expect(load).toBeEnabled();
	await load.click();
	await expect(dialog).toBeHidden();
}

// Opens Load CSV from `button` in `scope` and chooses the file, which it charts.
async function loadCsv(
	page: Page,
	scope: Locator,
	file: string,
	text: string,
	button = "Load CSV",
) {
	await scope.getByRole("button", { name: button, exact: true }).click();
	const dialog = page.getByRole("dialog", { name: /^Load p_max_pu for / });
	await chooseFile(page, dialog, file, text);
	await expect(dialog.getByText(file)).toBeVisible();
	await expect(
		dialog.getByRole("img", { name: "The loaded series" }),
	).toBeVisible();
	return dialog;
}

// The network's only bus fills the required `bus` by itself.
async function addInPanel(page: Page, name: string, onlyBus: string) {
	await page
		.getByRole("button", { name: "More ways to add generators" })
		.click();
	await page.getByRole("menuitem", { name: "Add in a panel…" }).click();
	const form = page.getByRole("form", { name: "Add generators" });
	await form.getByRole("textbox", { name: "Name" }).fill(name);
	await expect(form.getByRole("combobox", { name: /^bus\b/ })).toHaveValue(
		onlyBus,
	);
	return form;
}

async function duplicate(page: Page, component: string) {
	await cellOf(page, component, "p_nom").click({ button: "right" });
	await page.getByRole("menuitem", { name: "Duplicate…" }).click();
	const form = page.getByRole("form", { name: `Duplicate ${component}` });
	await expect(form).toBeVisible();
	return form;
}

// Each event is dispatched on `over` and bubbles to the window's handlers; each answers
// whether a handler cancelled it, as a browser's drop needs its dragover cancelled.
async function dragOver(over: Locator, name: string, text: string) {
	const dataTransfer = await over.page().evaluateHandle(
		([fileName, contents]) => {
			const transfer = new DataTransfer();
			transfer.items.add(new File([contents], fileName, { type: "text/csv" }));
			return transfer;
		},
		[name, text] as const,
	);
	const fire = (type: string) =>
		over.evaluate(
			(element, [eventType, transfer]) => {
				const event = new DragEvent(eventType, {
					bubbles: true,
					cancelable: true,
					dataTransfer: transfer,
				});
				element.dispatchEvent(event);
				return event.defaultPrevented;
			},
			[type, dataTransfer] as const,
		);
	await fire("dragenter");
	expect(await fire("dragover")).toBe(true);
	return () => fire("drop");
}

// Waits for each key's focus move before the next, so a slow one is not overshot, and
// answers each stop it passed as role:label:column. Tab first steps through a date or
// time input's own fields, which moves no focus.
async function pressUntilFocused(page: Page, key: string, target: Locator) {
	const stops: string[] = [];
	for (let presses = 0; presses < 60; presses++) {
		if (await target.evaluate((element) => element === document.activeElement))
			return stops;
		const before = await page.evaluateHandle(() => document.activeElement);
		const fields = await before.evaluate(
			(element) =>
				element instanceof HTMLInputElement &&
				["date", "datetime-local", "time"].includes(element.type),
		);
		await page.keyboard.press(key);
		if (!fields)
			await expect
				.poll(() =>
					before.evaluate((element) => element !== document.activeElement),
				)
				.toBe(true);
		stops.push(
			await page.evaluate(() => {
				const active = document.activeElement;
				return [
					active?.getAttribute("role") ?? active?.tagName.toLowerCase(),
					active?.getAttribute("aria-label") ?? "",
					active?.getAttribute("col-id") ?? "",
				].join(":");
			}),
		);
	}
	await expect(target).toBeFocused();
	return stops;
}

// Runs axe on `scope` in light and in dark, which the theme follows from the system.
async function expectAccessible(page: Page, scope: Locator) {
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ colorScheme });
		await expect(page.locator("html")).toHaveClass(
			new RegExp(`\\b${colorScheme}\\b`),
		);
		// A colour mid-transition would be measured for contrast.
		await expect
			.poll(() =>
				page.evaluate(() =>
					document
						.getAnimations()
						.filter(
							(animation) =>
								animation.playState === "running" &&
								animation.timeline === document.timeline &&
								animation.effect?.getTiming().iterations !==
									Number.POSITIVE_INFINITY,
						)
						.map((animation) =>
							animation instanceof CSSTransition
								? `transition ${animation.transitionProperty}`
								: `animation ${(animation as CSSAnimation).animationName}`,
						),
				),
			)
			.toEqual([]);
		if (!(await page.evaluate(() => "axe" in window)))
			await page.addScriptTag({ path: AXE_SOURCE });
		const violations = await scope.evaluate(async (element) => {
			const { axe } = window as unknown as {
				axe: typeof import("axe-core");
			};
			const { violations } = await axe.run(element);
			return violations.map(
				(violation) =>
					`${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
			);
		});
		expect(violations, `axe in ${colorScheme}`).toEqual([]);
	}
	await page.emulateMedia({ colorScheme: "light" });
}

test("a typed value goes into the draft, is saved, and reads back after a reload", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	await page.goto(`${base}/components/generators`);
	const panel = await openPanel(page, "Z2 wind");

	// Act
	await typeValue(page, panel, 1, "0.5");
	await expectAccessible(page, panel);
	await saveVersion(page, request, api, { accessible: true });
	await page.reload();
	const reread = await openPanel(page, "Z2 wind");

	// Assert
	await expect(valueAt(reread, 1)).toHaveText("0.5");
	await expect(valueAt(reread, 2)).toHaveText(String(WIND[2]));
	await expectSaved(
		request,
		api,
		"Z2 wind",
		WIND.map((value, at) => (at === 1 ? 0.5 : value)),
	);
});

test("from the keyboard, arrowing onto a series previews it, Enter opens its panel, a value is typed, and Escape returns to the cell", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithSeries(request);
	await page.goto(`${base}/components/generators`);
	await expect(chipOf(page, "Z2 wind")).toBeVisible();
	await cellOf(page, "Z2 wind", "name").click();

	// Act
	const across = await pressUntilFocused(
		page,
		"ArrowRight",
		cellOf(page, "Z2 wind", "p_max_pu"),
	);
	const card = hoverCard(page);
	await expect(cardStat(card, "Range")).toHaveText("0 – 1");
	await expectAccessible(page, card);
	await page.keyboard.press("Enter");
	const panel = panelOf(page, "Z2 wind");
	await expect(panel).toBeFocused();
	await expectValuesShown(panel);
	const first = valueAt(panel, 0);
	const down = await pressUntilFocused(page, "Tab", first);
	await page.keyboard.press("Enter");
	const input = page.getByRole("textbox", { name: /^p_max_pu at / });
	await expect(input).toBeFocused();
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.type("0.7");
	await page.keyboard.press("Enter");
	await expect(first).toHaveText(/^0\.7\s*Edited in your draft$/);
	await page.keyboard.press("Escape");

	// Assert
	expect(across).toContain("gridcell::p_nom");
	expect(down).toEqual(
		expect.arrayContaining([
			"button:Close:",
			"slider:Start of the time window:",
			"slider:End of the time window:",
			"columnheader::value",
		]),
	);
	await expect(panel).toBeHidden();
	await expect(cellOf(page, "Z2 wind", "p_max_pu")).toBeFocused();
	await expectStored(page, DRAFT_OF_ONE);
});

test("a preview arrowed onto opens its panel from its title", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithSeries(request);
	await page.goto(`${base}/components/generators`);
	await expect(chipOf(page, "Z2 wind")).toBeVisible();
	await cellOf(page, "Z2 wind", "name").click();
	await pressUntilFocused(
		page,
		"ArrowRight",
		cellOf(page, "Z2 wind", "p_max_pu"),
	);
	const card = hoverCard(page);
	await expect(cardStat(card, "Range")).toHaveText("0 – 1");

	// Act
	await card.getByRole("button", { name: "Z2 wind" }).click();

	// Assert
	await expect(panelOf(page, "Z2 wind")).toBeVisible();
});

test("Load CSV by its button fits a file into the draft, which is saved and reads back after a reload", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	const loaded = HOURS.map((_, hour) => hour / 100);
	await page.goto(`${base}/components/generators`);
	const panel = await openPanel(page, "Z2 wind");

	// Act
	const dialog = await loadCsv(page, panel, "wind.csv", csvOf(loaded));
	await expect(dialog).toHaveAccessibleName("Load p_max_pu for Z2 wind");
	await expectAccessible(page, dialog);
	await loadInto(dialog);
	await expect(valueAt(panel, 1)).toHaveText(String(loaded[1]));
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	await expectValues(await openPanel(page, "Z2 wind"), loaded);
	await expectSaved(request, api, "Z2 wind", loaded);
});

test("a .csv dropped over the series panel names the series, then opens Load CSV with the file", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithSeries(request);
	const loaded = HOURS.map(() => 0.25);
	await page.goto(`${base}/components/generators`);
	const panel = await openPanel(page, "Z2 wind");

	// Act
	const drop = await dragOver(panel, "dropped.csv", csvOf(loaded));
	await expect(
		page.getByText("Drop to load into Z2 wind · p_max_pu"),
	).toBeVisible();
	expect(await drop()).toBe(true);

	// Assert
	const dialog = page.getByRole("dialog", {
		name: "Load p_max_pu for Z2 wind",
	});
	await expect(dialog.getByText("dropped.csv")).toBeVisible();
	await loadInto(dialog);
	await expect(valueAt(panel, 0)).toHaveText("0.25");
	await expectStored(page, DRAFT_OF_ONE);
});

test("Add series starts a series from the static value, Copy from… replaces it with another series, and the copy reads back after a save and a reload", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	await page.goto(`${base}/components/generators`);
	const panel = await addSeries(page, "Z1 gas");
	await expectEveryHour(panel, String(GAS_STATIC));

	// Act
	const dialog = await openCopyFrom(page, panel, "Z2 wind");
	await expectAccessible(page, dialog);
	await copyInto(dialog);
	await expect(valueAt(panel, 1)).toHaveText(String(WIND[1]));
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	await expectValues(await openPanel(page, "Z1 gas"), WIND);
	await expectSaved(request, api, "Z1 gas", WIND);
});

test("a component added in the panel with a loaded series is saved in one version and reads back after a reload", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	const loaded = HOURS.map((_, hour) => (hour % 2) / 2);
	await page.goto(`${base}/components/generators`);
	const add = await addInPanel(page, "Z3 wind", "Z1");

	// Act
	const dialog = await loadCsv(
		page,
		add,
		"z3.csv",
		csvOf(loaded),
		"Load CSV for Availability",
	);
	await loadInto(dialog, "Load into the form");
	await expect(add.getByText("24 steps", { exact: true })).toBeVisible();
	await expectAccessible(page, add);
	await add.getByRole("button", { name: "Add to draft" }).click();
	await expect(await addedChipOf(page, "Z3 wind")).toBeVisible();
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	await expectValues(await openPanel(page, "Z3 wind"), loaded);
	await expectSaved(request, api, "Z3 wind", loaded);
});

test("Duplicate carries the source's series into the draft, and the copy reads back after a save and a reload", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	await page.goto(`${base}/components/generators`);

	// Act
	const copy = await duplicate(page, "Z2 wind");
	await expect(copy.getByText("24 steps", { exact: true })).toBeVisible();
	await expect(copy.getByText("Copied from Z2 wind")).toBeVisible();
	await copy.getByRole("button", { name: "Add to draft" }).click();
	await expect(await addedChipOf(page, "Z2 wind 2")).toBeVisible();
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	await expectValues(await openPanel(page, "Z2 wind 2"), WIND);
	await expectSaved(request, api, "Z2 wind 2", WIND);
});

test("Remove takes the series out in the draft, the cell falls back to the default, and the component is saved without it", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	await page.goto(`${base}/components/generators`);
	const panel = await openPanel(page, "Z2 wind");

	// Act
	await removeSeries(page, panel, "Z2 wind");
	await expectStatic(page, "Z2 wind", String(P_MAX_PU_DEFAULT));
	await expectStored(page, DRAFT_OF_ONE);
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	await expect(cellOf(page, "Z2 wind", "p_nom")).toHaveText("900");
	await expectStatic(page, "Z2 wind", String(P_MAX_PU_DEFAULT));
	await expectSaved(request, api, "Z2 wind", undefined);
});

const NEWER_WIND = HOURS.map(() => 0.8);
const GAS = HOURS.map(() => 0.9);
const NEWER_GAS = HOURS.map(() => 0.6);

async function editInPanel(
	page: Page,
	component: string,
	step: number,
	text: string,
) {
	await typeValue(page, await openPanel(page, component), step, text);
	await page.keyboard.press("Escape");
	await expect(panelOf(page, component)).toBeHidden();
}

async function patchSeries(
	request: APIRequestContext,
	api: string,
	series: Record<string, readonly number[]>,
) {
	await expect(
		request.patch(`${api}/series`, {
			data: { generators: { p_max_pu: series } },
		}),
	).resolves.toBeOK();
}

const reapplyButton = (dialog: Locator) =>
	dialog.getByRole("button", { name: /^Move to v\d+$/ });

async function openReapply(page: Page, components: readonly string[]) {
	await page
		.getByRole("region", { name: "Draft behind" })
		.getByRole("button", { name: /^Move changes to v\d+…$/ })
		.click();
	const dialog = page.getByRole("dialog", {
		name: /^Move your changes to v/,
	});
	const choice = (component: string, side: "Keep" | "Drop") =>
		dialog
			.getByRole("list", { name: "Series to move" })
			.getByRole("listitem")
			.filter({ hasText: component })
			.getByRole("button", { name: `${side} p_max_pu of ${component}` });
	for (const component of components)
		for (const side of ["Keep", "Drop"] as const)
			await expect(choice(component, side)).toHaveAttribute(
				"aria-pressed",
				"false",
			);
	await expect(reapplyButton(dialog)).toBeDisabled();
	const choose = async (component: string, side: "Keep" | "Drop") => {
		await choice(component, side).click();
		await expect(choice(component, side)).toHaveAttribute(
			"aria-pressed",
			"true",
		);
	};
	return { dialog, choose };
}

async function reapply(page: Page, dialog: Locator) {
	await expect(reapplyButton(dialog)).toBeEnabled();
	await reapplyButton(dialog).click();
	await expect(page.getByText(/^Moved to v\d+$/)).toBeVisible();
}

test("of two series a newer version changed, moving the changes waits for a choice on each, keeps the edit to one over the newer values and drops the other", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	await expect(writeSeries(request, api, "Z1 gas", GAS)).resolves.toBeOK();
	await page.goto(`${base}/components/generators`);
	await editInPanel(page, "Z2 wind", 0, "0.5");
	await editInPanel(page, "Z1 gas", 0, "0.3");
	await expectStored(page, /^V\d+ · Draft · 2 changes, open versions$/);
	await patchSeries(request, api, {
		"Z2 wind": NEWER_WIND,
		"Z1 gas": NEWER_GAS,
	});
	await page.reload();

	// Act
	const { dialog, choose } = await openReapply(page, ["Z2 wind", "Z1 gas"]);
	await choose("Z2 wind", "Keep");
	await expect(reapplyButton(dialog)).toBeDisabled();
	await choose("Z1 gas", "Drop");
	await expectAccessible(page, dialog);
	await reapply(page, dialog);
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	const reread = await openPanel(page, "Z2 wind");
	await expect(valueAt(reread, 0)).toHaveText("0.5");
	await expect(valueAt(reread, 1)).toHaveText("0.8");
	await expectSaved(
		request,
		api,
		"Z2 wind",
		NEWER_WIND.map((value, at) => (at === 0 ? 0.5 : value)),
	);
	await expectSaved(request, api, "Z1 gas", NEWER_GAS);
});

test("of two series a newer version changed, moving the changes drops the edit to one so its newer values stay, and keeps the other with the draft's other change", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	await expect(writeSeries(request, api, "Z1 gas", GAS)).resolves.toBeOK();
	await page.goto(`${base}/components/generators`);
	await editInPanel(page, "Z2 wind", 0, "0.5");
	await editInPanel(page, "Z1 gas", 0, "0.3");
	await typeGridValue(page, "Z1 gas", "p_nom", "1700");
	await expectStored(page, /^V\d+ · Draft · 3 changes, open versions$/);
	await patchSeries(request, api, {
		"Z2 wind": NEWER_WIND,
		"Z1 gas": NEWER_GAS,
	});
	await page.reload();

	// Act
	const { dialog, choose } = await openReapply(page, ["Z2 wind", "Z1 gas"]);
	await choose("Z2 wind", "Drop");
	await expect(reapplyButton(dialog)).toBeDisabled();
	await choose("Z1 gas", "Keep");
	await expect(dialog.getByRole("status", { name: "Left out" })).toHaveText(
		"1 series edit is left out: you dropped it.",
	);
	await reapply(page, dialog);
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	await expect(cellOf(page, "Z1 gas", "p_nom")).toHaveText("1,700");
	const reread = await openPanel(page, "Z2 wind");
	await expect(valueAt(reread, 0)).toHaveText("0.8");
	await expect(valueAt(reread, 1)).toHaveText("0.8");
	await expectSaved(request, api, "Z2 wind", NEWER_WIND);
	await expectSaved(
		request,
		api,
		"Z1 gas",
		NEWER_GAS.map((value, at) => (at === 0 ? 0.3 : value)),
	);
});

const seriesPage = (base: string, search = "") =>
	`${base}/components/generators/series?attribute=p_max_pu${search}`;

const pageValues = (page: Page) => page.getByRole("grid", { name: "Values" });

const pageCell = (page: Page, step: number, component: string) =>
	cellOf(pageValues(page), String(step), `c:${component}`);

// The chart takes keys only once it has drawn, which can come after it shows.
async function drawnChart(page: Page, name: string) {
	const chart = page.getByRole("img", { name });
	await expect(
		page.locator('[data-state="drawn"]', { has: chart }),
	).toBeVisible();
	return chart;
}

const highlightedHours = (page: Page) =>
	pageValues(page).locator('[role="gridcell"][aria-current="time"]');

// From the keyboard, from a stop after the Time window button, to the hours of 1 Jan 2030
// from `from` to `to`, through the From and To times. Typing into a time input fills its
// fields in the order of the language this file pins: hour, minute, AM or PM.
async function setTimeWindow(page: Page, from: number, to: number) {
	const typed = (hour: number) =>
		`${String(hour % 12 || 12).padStart(2, "0")}00${hour < 12 ? "A" : "P"}`;
	await pressUntilFocused(
		page,
		"Shift+Tab",
		page.getByRole("button", { name: /^Time window/ }),
	);
	await page.keyboard.press("Enter");
	const fromTime = page.getByLabel("From time");
	await pressUntilFocused(page, "Tab", fromTime);
	await page.keyboard.type(typed(from));
	await page.keyboard.press("Enter");
	await pressUntilFocused(page, "Tab", page.getByLabel("To time"));
	await page.keyboard.type(typed(to));
	await page.keyboard.press("Enter");
	await expect(fromTime).toHaveValue(`${String(from).padStart(2, "0")}:00`);
	await page.keyboard.press("Escape");
}

async function openSeriesPage(page: Page, base: string, search = "") {
	await page.goto(seriesPage(base, search));
	await expect(pageCell(page, 0, "Z2 wind")).toHaveText(String(WIND[0]));
}

async function typePageValue(
	page: Page,
	step: number,
	component: string,
	text: string,
) {
	await pageCell(page, step, component).dblclick();
	const input = page.getByRole("textbox", {
		name: new RegExp(`^p_max_pu of ${component} at `),
	});
	await input.fill(text);
	await input.press("Enter");
	await expect(pageCell(page, step, component)).toHaveText(
		new RegExp(`^${text.replace(".", "\\.")}\\s*Edited in your draft$`),
	);
}

async function chooseSheet(page: Page, name: string, text: string) {
	await page.getByRole("button", { name: "Import a sheet" }).click();
	const dialog = page.getByRole("dialog", { name: "Import p_max_pu" });
	await chooseFile(page, dialog, name, text);
	await expect(dialog.getByRole("list", { name: "Columns" })).toBeVisible();
	return dialog;
}

// Imports `series` columns over a draft that edits `edited` of them, which asks first.
async function importOverEdits(
	page: Page,
	dialog: Locator,
	series: number,
	edited: number,
) {
	await dialog.getByRole("button", { name: `Import ${series} series` }).click();
	const guard = page.getByRole("alertdialog", {
		name: `Unsaved edits to ${edited} series this import replaces`,
	});
	await expect(guard).toBeVisible();
	return guard;
}

async function saveDraftFirst(page: Page, guard: Locator, next: number) {
	await guard.getByRole("button", { name: "Save draft…" }).click();
	const save = page.getByRole("dialog", { name: "Save a new version" });
	await save.getByRole("button", { name: `Save v${next}` }).click();
}

const sheetOf = (
	columns: Record<string, readonly number[]>,
	{ separator = ",", time = "time" } = {},
) =>
	[
		[time, ...Object.keys(columns)].join(separator),
		...HOURS.map((hour, at) =>
			[
				hour.replace("T", " "),
				...Object.values(columns).map((values) => values[at]),
			].join(separator),
		),
	].join("\n");

test("Open in the series panel opens the full page on its attribute and component", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithSeries(request);
	await page.goto(`${base}/components/generators`);
	const panel = await openPanel(page, "Z2 wind");

	// Act
	await panel.getByRole("link", { name: "Open" }).click();

	// Assert
	await expect(page).toHaveURL(
		(url) =>
			url.pathname === `${base}/components/generators/series` &&
			url.searchParams.get("attribute") === "p_max_pu" &&
			url.searchParams.get("name") === "Z2 wind",
	);
	await expect(page.getByText("1–1 of 1")).toBeVisible();
	await expect(pageCell(page, 0, "Z2 wind")).toHaveText(String(WIND[0]));
	await expect(pageCell(page, 0, "Z1 gas")).toHaveCount(0);
});

test("the column header's series count opens the full page on that attribute", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithSeries(request);
	await page.goto(`${base}/components/generators`);

	// Act
	await followSeriesCount(page, "p_max_pu", "1 series");

	// Assert
	await expect(page).toHaveURL(
		(url) =>
			url.pathname === `${base}/components/generators/series` &&
			url.searchParams.get("attribute") === "p_max_pu" &&
			!url.searchParams.has("name"),
	);
	await expect(page.getByText("1–2 of 2")).toBeVisible();
	await expect(pageCell(page, 0, "Z2 wind")).toHaveText(String(WIND[0]));
});

test("a value typed on the full page goes into the draft, is saved, and reads back after a reload", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	await openSeriesPage(page, base);

	// Act
	await typePageValue(page, 1, "Z2 wind", "0.5");
	await expectAccessible(page, page.getByRole("main"));
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	await expect(pageCell(page, 1, "Z2 wind")).toHaveText("0.5");
	await expect(pageCell(page, 2, "Z2 wind")).toHaveText(String(WIND[2]));
	await expectSaved(
		request,
		api,
		"Z2 wind",
		WIND.map((value, at) => (at === 1 ? 0.5 : value)),
	);
});

test("from the keyboard, the full page's readout highlights the hour, its time window sets the rows, and a value is typed", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithSeries(request);
	await openSeriesPage(page, base, "&name=Z2 wind");
	const chart = await drawnChart(page, "p_max_pu of Z2 wind");
	await page.getByRole("combobox", { name: "Attribute" }).focus();

	// Act
	await pressUntilFocused(page, "Tab", chart);
	await page.keyboard.press("End");
	await expect(highlightedHours(page)).toHaveText(["2030-01-01 23:00"]);
	await setTimeWindow(page, 6, 11);
	await expect(
		page.getByText("6 of 24 timesteps · 1 Jan 06:00 to 1 Jan 11:00"),
	).toBeVisible();
	await expect(pageValues(page)).toHaveAttribute("aria-rowcount", "7");
	const first = pageCell(page, 6, "Z2 wind");
	await expect(first).toHaveText(String(WIND[6]));
	await expect(pageCell(page, 11, "Z2 wind")).toHaveText(String(WIND[11]));
	await pressUntilFocused(page, "Tab", first);
	await page.keyboard.press("Enter");
	const input = page.getByRole("textbox", { name: /^p_max_pu of Z2 wind at / });
	await expect(input).toBeFocused();
	await page.keyboard.press("ControlOrMeta+A");
	await page.keyboard.type("0.7");
	await page.keyboard.press("Enter");

	// Assert
	await expect(first).toHaveText(/^0\.7\s*Edited in your draft$/);
	await expect(pageValues(page)).toHaveAttribute("aria-rowcount", "7");
	await expectStored(page, DRAFT_OF_ONE);
});

test("the full page shows 8 components at a time, pages to the rest, and its name filter narrows them", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	const names = Array.from({ length: 9 }, (_, at) => `Z3 wind ${at + 1}`);
	await addGenerators(request, api, names);
	await patchSeries(
		request,
		api,
		Object.fromEntries(names.map((name) => [name, WIND])),
	);
	await openSeriesPage(page, base);

	// Act
	await expect(page.getByText("1–8 of 11")).toBeVisible();
	await expect(pageCell(page, 0, "Z3 wind 9")).toHaveCount(0);
	await page.getByRole("button", { name: "Next page" }).click();
	await expect(page.getByText("9–11 of 11")).toBeVisible();
	await expect(pageCell(page, 1, "Z3 wind 9")).toHaveText(String(WIND[1]));
	await expect(pageCell(page, 1, "Z2 wind")).toHaveCount(0);
	await nameContains(page, "Z2");

	// Assert
	await expect(page.getByText("1–1 of 1")).toBeVisible();
	await expect(pageCell(page, 1, "Z2 wind")).toHaveText(String(WIND[1]));
	await expect(pageCell(page, 1, "Z3 wind 9")).toHaveCount(0);
});

test("Import a sheet asks first over a draft edit it replaces, Save draft… saves the edit, and the import lands in the next version", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	const wind = HOURS.map(() => 0.4);
	await openSeriesPage(page, base);
	await typePageValue(page, 1, "Z2 wind", "0.5");
	await expectStored(page, DRAFT_OF_ONE);
	const before = await latestVersion(request, api);

	// Act
	const dialog = await chooseSheet(
		page,
		"sheet.csv",
		sheetOf({ "Z1 gas": GAS, "Z2 wind": wind }),
	);
	await expect(dialog.getByText("Z2 wind has unsaved edits")).toBeVisible();
	await expectAccessible(page, dialog);
	const guard = await importOverEdits(page, dialog, 2, 1);
	await expectAccessible(page, guard);
	await saveDraftFirst(page, guard, before + 1);
	await expect(
		page.getByText("Imported p_max_pu: 1 new, 1 replaced."),
	).toBeVisible();
	await expect(dialog).toBeHidden();
	await expectStored(page, savedAs(before + 2));
	await page.reload();

	// Assert
	expect(await latestVersion(request, api)).toBe(before + 2);
	await expect(pageCell(page, 0, "Z1 gas")).toHaveText(String(GAS[0]));
	await expect(pageCell(page, 1, "Z2 wind")).toHaveText("0.4");
	await expectSaved(
		request,
		api,
		"Z2 wind",
		WIND.map((value, at) => (at === 1 ? 0.5 : value)),
		before + 1,
	);
	await expectSaved(request, api, "Z1 gas", GAS, before + 2);
	await expectSaved(request, api, "Z2 wind", wind, before + 2);
});

test("a value typed into one series and a column dropped into another on the full page are saved together in one version", async ({
	page,
	request,
}) => {
	// Arrange
	const { base, api } = await networkWithSeries(request);
	const loaded = HOURS.map((_, hour) => hour / 100);
	await expect(writeSeries(request, api, "Z1 gas", GAS)).resolves.toBeOK();
	await openSeriesPage(page, base);
	const before = await latestVersion(request, api);

	// Act
	await typePageValue(page, 2, "Z1 gas", "0.3");
	await nameContains(page, "Z2 wind");
	await expect(page.getByText("1–1 of 1")).toBeVisible();
	const drop = await dragOver(
		page.getByRole("main"),
		"wind.csv",
		csvOf(loaded),
	);
	await expect(
		page.getByText(
			"one column that fits the axis loads into the filtered component",
		),
	).toBeVisible();
	expect(await drop()).toBe(true);
	const dialog = page.getByRole("dialog", {
		name: "Load p_max_pu for Z2 wind",
	});
	await expect(dialog.getByText("wind.csv")).toBeVisible();
	await loadInto(dialog);
	await expect(pageCell(page, 1, "Z2 wind")).toHaveText(
		/^0\.01\s*Edited in your draft$/,
	);
	await expectStored(page, /^V\d+ · Draft · 2 changes, open versions$/);
	await saveVersion(page, request, api);
	await page.reload();

	// Assert
	expect(await latestVersion(request, api)).toBe(before + 1);
	await expect(pageCell(page, 1, "Z2 wind")).toHaveText("0.01");
	await expectSaved(
		request,
		api,
		"Z1 gas",
		GAS.map((value, at) => (at === 2 ? 0.3 : value)),
	);
	await expectSaved(request, api, "Z2 wind", loaded);
});

test("a .csv dropped on the full page names Import a sheet, then opens it with the file", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithSeries(request);
	await openSeriesPage(page, base);

	// Act
	const drop = await dragOver(
		page.getByRole("main"),
		"winter.csv",
		sheetOf({ "Z2 wind": HOURS.map(() => 0.3) }),
	);
	await expect(
		page.getByText(/^Drop a CSV to import series into .+ · p_max_pu$/),
	).toBeVisible();
	expect(await drop()).toBe(true);

	// Assert
	const dialog = page.getByRole("dialog", { name: "Import p_max_pu" });
	await expect(dialog.getByText("winter.csv")).toBeVisible();
	await expect(dialog.getByRole("list", { name: "Columns" })).toBeVisible();
	await expect(
		dialog.getByRole("button", { name: "Import 1 series" }),
	).toBeEnabled();
});

test("a timed table pasted on a later row of the full page lands as edits at its own times", async ({
	page,
	request,
}) => {
	// Arrange
	const { base } = await networkWithSeries(request);
	const pasted = WIND.map((value, at) => (at === 3 || at === 4 ? 0.6 : value));
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await openSeriesPage(page, base);
	await page.evaluate(
		(text) => navigator.clipboard.writeText(text),
		sheetOf({ "Z2 wind": pasted }, { separator: "\t", time: "Hour" }),
	);

	// Act
	await pageCell(page, 10, "Z2 wind").click();
	await page.keyboard.press("ControlOrMeta+V");

	// Assert
	await expect(
		page.getByText("Pasted 2 changed values into the draft."),
	).toBeVisible();
	for (const step of [3, 4])
		await expect(pageCell(page, step, "Z2 wind")).toHaveText(
			/^0\.6\s*Edited in your draft$/,
		);
	for (const step of [2, 13, 14])
		await expect(pageCell(page, step, "Z2 wind")).toHaveText(
			String(WIND[step]),
		);
	await expect(
		page.getByRole("dialog", { name: "Import p_max_pu" }),
	).toHaveCount(0);
	await expectStored(page, DRAFT_OF_ONE);
});
