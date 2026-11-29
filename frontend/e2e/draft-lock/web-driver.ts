import {
	type APIRequestContext,
	expect,
	type Locator,
	type Page,
} from "@playwright/test";
import type { DraftLockDriver, NetworkSpec, SeriesRefresh } from "./driver";

const SERIES_ATTRIBUTE = "p_max_pu";

const hoursFrom = (count: number) =>
	Array.from({ length: count }, (_, at) => {
		const day = new Date(Date.UTC(2030, 0, 1 + Math.floor(at / 24)));
		return `${day.toISOString().slice(0, 10)}T${String(at % 24).padStart(2, "0")}:00`;
	});

const thousands = (value: number) => value.toLocaleString("en-US");

const cell = (scope: Page | Locator, row: string, column: string) =>
	scope.locator(`[row-id="${row}"] [col-id="${column}"]`);

const seriesGrid = (page: Page) => page.getByRole("grid", { name: "Values" });

const seriesCell = (page: Page, step: number, generator: string) =>
	cell(seriesGrid(page), String(step), `c:${generator}`);

const versionChip = (page: Page, name: RegExp) =>
	page.getByRole("banner").getByRole("button", { name });

// The banner is a bare div, so it is found by holding exactly its two parts, which keeps
// the Stale band's and Restore's own Take over out of reach.
const readerBanner = (page: Page) =>
	page.locator("div").filter({ hasText: /^Editing in another tabTake over$/ });

const takeOverButton = (page: Page) =>
	readerBanner(page).getByRole("button", { name: "Take over" });

const anotherTab = (page: Page) =>
	readerBanner(page).getByText("Editing in another tab");

const flushFrames = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<void>((done) =>
				requestAnimationFrame(() => requestAnimationFrame(() => done())),
			),
	);

// Run in the page before its scripts, so a band that shows only briefly is still seen.
function watchStaleDraft() {
	const seen = { stale: false };
	Object.defineProperty(window, "conductorStaleDraftSeen", {
		get: () => seen.stale,
	});
	const look = () => {
		if (document.querySelector('section[aria-label="Stale draft"]'))
			seen.stale = true;
	};
	new MutationObserver(look).observe(document, {
		childList: true,
		subtree: true,
		attributes: true,
	});
	look();
}

function recordSeriesValues() {
	const seen: Record<string, number> = {};
	Object.defineProperty(window, "conductorSeriesSeen", { value: seen });
	const scan = () => {
		for (const each of document.querySelectorAll(
			'[role="grid"][aria-label="Values"] [role="gridcell"]',
		)) {
			const value = /^([\d.]+)Edited in your draft/.exec(
				each.textContent ?? "",
			)?.[1];
			if (value !== undefined) seen[value] ??= Date.now();
		}
	};
	new MutationObserver(scan).observe(document, {
		childList: true,
		subtree: true,
		characterData: true,
	});
	scan();
}

// Listens on the drafts' channel without ever posting to it.
function recordDraftChannel() {
	const log: { at: number; data: unknown }[] = [];
	Object.defineProperty(window, "conductorChannelLog", { value: log });
	new BroadcastChannel("conductor.drafts").addEventListener(
		"message",
		({ data }) => {
			log.push({ at: performance.timeOrigin + performance.now(), data });
		},
	);
}

interface ChannelEntry {
	at: number;
	data: unknown;
}

const channelKind = (entry: ChannelEntry) =>
	typeof entry.data === "object" && entry.data !== null
		? (entry.data as { kind?: string }).kind
		: undefined;

interface Held {
	arrived: Promise<void>;
	release: () => void;
}

const HELD_ARRIVES_WITHIN_MS = 10_000;

function rejectAfter(ms: number, message: string) {
	return new Promise<never>((_, reject) =>
		setTimeout(() => reject(new Error(message)), ms),
	);
}

export class WebDriver implements DraftLockDriver {
	private readonly pages = new Map<string, Page>();
	private fixtureTaken = false;
	private readonly held = new Map<string, Held>();
	private spec: NetworkSpec | undefined;
	private network = "";
	private versionAtStart = 0;
	private versionId = "";

	constructor(
		private readonly fixture: Page,
		private readonly request: APIRequestContext,
	) {}

	private get api() {
		return `/api/projects/${this.spec?.project}/networks/${this.network}`;
	}

	private get base() {
		return `/projects/${this.spec?.project}/networks/${this.network}`;
	}

	private async pageOf(tab: string) {
		const known = this.pages.get(tab);
		if (known !== undefined) return known;
		const page = this.fixtureTaken
			? await this.fixture.context().newPage()
			: this.fixture;
		this.fixtureTaken = true;
		await page.addInitScript(watchStaleDraft);
		await page.addInitScript(recordDraftChannel);
		this.pages.set(tab, page);
		return page;
	}

	private async latestVersion() {
		const response = await this.request.get(`${this.api}/versions`);
		await expect(response).toBeOK();
		const { items } = (await response.json()) as {
			items: { version_number: number }[];
		};
		return Math.max(...items.map((version) => version.version_number));
	}

	private async posted(path: string, data: object) {
		await expect(await this.request.post(path, { data })).toBeOK();
	}

	async hasNetwork(spec: NetworkSpec) {
		this.spec = spec;
		this.network = spec.network;
		await this.posted("/api/projects", { name: spec.project });
		const created = await this.request.post(
			`/api/projects/${spec.project}/networks`,
			{
				data: {
					name: spec.network,
					framework: "PyPSA",
					timesteps: hoursFrom(spec.timesteps),
				},
			},
		);
		await expect(created).toBeOK();
		this.versionId = (
			(await created.json()) as { version_id: string }
		).version_id;
		await this.posted(`${this.api}/components:batch`, {
			title: "Seed",
			operations: [
				{ op: "create", type: "buses", name: "Z1", body: {} },
				...spec.generators.map(({ name, capacity }) => ({
					op: "create",
					type: "generators",
					name,
					body: { bus: "Z1", p_nom: capacity },
				})),
			],
		});
		for (const { name, series } of spec.generators) {
			if (series === undefined) continue;
			const written = await this.request.put(
				`${this.api}/series/generators/${SERIES_ATTRIBUTE}/${name}`,
				{ data: { values: series } },
			);
			await expect(written).toBeOK();
		}
		this.versionAtStart = await this.latestVersion();
	}

	async hasRunningSolve() {
		const run = {
			id: "run-1",
			status: "running",
			submitted_at: new Date(Date.now() - 125_000).toISOString(),
			started_at: new Date(Date.now() - 121_000).toISOString(),
			network: {
				project: this.spec?.project,
				name: this.network,
				version_id: this.versionId,
			},
			warnings: [],
		};
		// The backend cannot hold a run running on demand, so the runs list is answered here.
		await this.fixture.context().route(
			(url) => url.pathname === "/api/runs",
			(route) =>
				route.request().method() === "GET"
					? route.fulfill({
							json: { items: [run], total: 1, limit: 1, offset: 0 },
						})
					: route.fallback(),
		);
	}

	async confirmSavedVersions(count: number) {
		await expect
			.poll(() => this.latestVersion(), {
				message: `the versions saved since the network was made`,
			})
			.toBe(this.versionAtStart + count);
	}

	async opensOverview(tab: string) {
		const page = await this.pageOf(tab);
		await page.goto(this.base);
		await expect(page.getByRole("heading", { level: 1 })).toContainText(
			this.network,
		);
	}

	async opensGenerators(tab: string) {
		const page = await this.pageOf(tab);
		await page.goto(`${this.base}/components/generators`);
		const [first] = this.spec?.generators ?? [];
		await expect(cell(page, first?.name ?? "", "name")).toBeVisible();
	}

	async opensSeries(tab: string) {
		const page = await this.pageOf(tab);
		await page.goto(
			`${this.base}/components/generators/series?attribute=${SERIES_ATTRIBUTE}`,
		);
		const [first] = this.spec?.generators ?? [];
		await expect(seriesCell(page, 0, first?.name ?? "")).not.toBeEmpty();
	}

	async closes(tab: string) {
		await (await this.pageOf(tab)).close();
		this.pages.delete(tab);
	}

	async editsCapacity(
		tab: string,
		{ generator, capacity }: { generator: string; capacity: number },
	) {
		const page = await this.pageOf(tab);
		const target = cell(page, generator, "p_nom");
		await target.dblclick();
		const input = page.locator(".ag-popup-editor").getByRole("textbox");
		await input.fill(String(capacity));
		await input.press("Enter");
		await expect(target).toContainText(thousands(capacity));
	}

	async opensAddGeneratorPanel(tab: string) {
		const page = await this.pageOf(tab);
		await page
			.getByRole("button", { name: "More ways to add generators" })
			.click();
		await page.getByRole("menuitem", { name: "Add in a panel…" }).click();
		await expect(
			page.getByRole("form", { name: "Add generators" }),
		).toBeVisible();
	}

	private async openSave(page: Page) {
		const next = (await this.latestVersion()) + 1;
		await page.getByRole("button", { name: "Save version" }).click();
		const dialog = page.getByRole("dialog", { name: "Save a new version" });
		await dialog.getByRole("button", { name: `Save v${next}` }).click();
		return { dialog, next };
	}

	async savesVersion(tab: string) {
		const page = await this.pageOf(tab);
		const { dialog, next } = await this.openSave(page);
		await expect(dialog).toBeHidden();
		await expect(page.getByText(`Saved v${next}`)).toBeVisible();
	}

	async startsSavingVersion(tab: string) {
		const page = await this.pageOf(tab);
		await this.openSave(page);
		await this.heldRequestArrived(tab);
	}

	private async holdsItsNext(tab: string, method: string, path: string) {
		const page = await this.pageOf(tab);
		let release = () => {};
		let arrive = () => {};
		const gate = new Promise<void>((done) => {
			release = done;
		});
		const arrived = new Promise<void>((done) => {
			arrive = done;
		});
		this.held.set(tab, { arrived, release });
		let taken = false;
		await page.route(
			(url) => url.pathname === path,
			async (route) => {
				if (taken || route.request().method() !== method)
					return route.fallback();
				taken = true;
				arrive();
				await gate;
				return route.continue();
			},
		);
	}

	holdsItsNextSave(tab: string) {
		return this.holdsItsNext(tab, "POST", `${this.api}/components:batch`);
	}

	holdsItsNextRename(tab: string) {
		return this.holdsItsNext(tab, "PATCH", this.api);
	}

	private async heldRequestArrived(tab: string) {
		const held = this.held.get(tab);
		if (held === undefined) return;
		await Promise.race([
			held.arrived,
			rejectAfter(
				HELD_ARRIVES_WITHIN_MS,
				`${tab} did not send the request it was to hold`,
			),
		]);
	}

	async letsItsHeldWriteFinish(tab: string) {
		this.held.get(tab)?.release();
	}

	async renamesNetwork(tab: string, to: string) {
		const page = await this.pageOf(tab);
		await page
			.getByRole("heading", { level: 1 })
			.getByRole("button", { name: this.network })
			.click();
		const input = page.getByRole("heading", { level: 1 }).getByRole("textbox");
		await input.fill(to);
		await input.press("Enter");
		await expect(page.getByText("Network renamed")).toBeVisible();
		this.network = to;
	}

	async startsRenamingNetwork(tab: string, to: string) {
		const page = await this.pageOf(tab);
		await page
			.getByRole("heading", { level: 1 })
			.getByRole("button", { name: this.network })
			.click();
		const input = page.getByRole("heading", { level: 1 }).getByRole("textbox");
		await input.fill(to);
		await input.press("Enter");
		this.network = to;
		await this.heldRequestArrived(tab);
	}

	async takesOver(tab: string) {
		const page = await this.pageOf(tab);
		await takeOverButton(page).click();
		await expect(anotherTab(page)).toBeHidden();
	}

	async startsTakingOver(tab: string) {
		const page = await this.pageOf(tab);
		await takeOverButton(page).click();
		await expect(takeOverButton(page)).toBeDisabled();
	}

	async typesSeriesValues(tab: string, values: readonly number[]) {
		const page = await this.pageOf(tab);
		const [first] = this.spec?.generators ?? [];
		await seriesCell(page, 0, first?.name ?? "").click();
		const editor = page.getByRole("textbox", {
			name: new RegExp(`^${SERIES_ATTRIBUTE} of ${first?.name} at `),
		});
		for (const value of values) {
			await page.keyboard.press("Enter");
			await expect(editor).toBeFocused();
			await page.keyboard.press("ControlOrMeta+A");
			await page.keyboard.type(String(value));
			await page.keyboard.press("Enter");
			await expect(editor).toBeHidden();
		}
	}

	async startsRecordingSeriesValues(tab: string) {
		await (await this.pageOf(tab)).evaluate(recordSeriesValues);
	}

	private async writesEnabled(page: Page) {
		await expect(
			page
				.getByRole("button", {
					name: /^(Save version|Solve|Cancel solve|Re-apply on .+)$/,
					disabled: false,
				})
				.first(),
		).toBeVisible();
	}

	async confirmIsWriter(tab: string) {
		const page = await this.pageOf(tab);
		await this.writesEnabled(page);
		await expect(anotherTab(page)).toBeHidden();
		await expect(takeOverButton(page)).toBeHidden();
	}

	async confirmIsReader(tab: string) {
		const page = await this.pageOf(tab);
		await expect(anotherTab(page)).toBeVisible();
		await expect(takeOverButton(page)).toBeVisible();
	}

	private channelLog(page: Page) {
		return page.evaluate(() =>
			(
				window as unknown as {
					conductorChannelLog: { at: number; data: unknown }[];
				}
			).conductorChannelLog.slice(),
		);
	}

	async confirmAcknowledgedTakeOver(tab: string) {
		const page = await this.pageOf(tab);
		await expect
			.poll(
				async () =>
					(await this.channelLog(page)).some(
						(entry) => channelKind(entry) === "releasing",
					),
				{ message: `${tab} acknowledging a Take over` },
			)
			.toBe(true);
	}

	async confirmTakeOverSettled(tab: string) {
		const page = await this.pageOf(tab);
		await expect(takeOverButton(page)).toBeEnabled();
	}

	async confirmSaveAndCleanupCameBeforeLetGo(tab: string) {
		const page = await this.pageOf(tab);
		const key = `${this.spec?.project}/${this.network}`;
		await expect
			.poll(
				async () =>
					(await this.channelLog(page)).some(
						(entry) => channelKind(entry) === "released",
					),
				{ message: `${tab} letting go of the lock` },
			)
			.toBe(true);
		const savedTimes = () =>
			page.evaluate(() =>
				(
					performance.getEntriesByType(
						"resource",
					) as PerformanceResourceTiming[]
				)
					.filter((entry) => entry.name.endsWith("/components:batch"))
					.map((entry) => performance.timeOrigin + entry.responseEnd),
			);
		await expect
			.poll(async () => (await savedTimes()).length, {
				message: `${tab}'s save response`,
			})
			.toBeGreaterThan(0);
		const [savedAt] = await savedTimes();
		const log = await this.channelLog(page);
		const letGoAt = log.find((entry) => channelKind(entry) === "released")?.at;
		expect(savedAt, `${tab}'s save response`).toBeDefined();
		expect(letGoAt, `${tab} letting go of the lock`).toBeDefined();
		const cleanedAt = log.find(
			(entry) => entry.data === key && entry.at > (savedAt ?? 0),
		)?.at;
		expect(cleanedAt, `${tab} clearing the saved draft`).toBeDefined();
		expect(cleanedAt ?? 0, "the draft cleared after the save").toBeGreaterThan(
			savedAt ?? 0,
		);
		expect(
			letGoAt ?? 0,
			"the lock let go after the draft cleared",
		).toBeGreaterThan(cleanedAt ?? 0);
	}

	async confirmShowsCapacity(
		tab: string,
		{ generator, capacity }: { generator: string; capacity: number },
	) {
		const page = await this.pageOf(tab);
		await expect(cell(page, generator, "p_nom")).toContainText(
			thousands(capacity),
		);
	}

	async confirmShowsDraft(tab: string, changes: number) {
		const page = await this.pageOf(tab);
		const noun = changes === 1 ? "change" : "changes";
		await expect(
			versionChip(
				page,
				new RegExp(
					`^V${this.versionAtStart} · Draft · ${changes} ${noun}, open versions$`,
				),
			),
		).toBeVisible();
	}

	async confirmShowsSavedVersion(tab: string, afterSaves: number) {
		const page = await this.pageOf(tab);
		await expect(
			versionChip(
				page,
				new RegExp(`^V${this.versionAtStart + afterSaves}, open versions$`),
			),
		).toBeVisible();
	}

	async confirmShowsStaleDraft(tab: string, changes: number) {
		const page = await this.pageOf(tab);
		const sits = changes === 1 ? "change sits" : "changes sit";
		await expect(
			page.getByRole("region", { name: "Stale draft" }),
		).toContainText(`Your ${changes} ${sits} on v${this.versionAtStart}`);
	}

	async confirmNeverShowedStaleDraft(tab: string) {
		const page = await this.pageOf(tab);
		const seen = await page.evaluate(
			() =>
				(window as unknown as { conductorStaleDraftSeen: boolean })
					.conductorStaleDraftSeen,
		);
		expect(seen, `${tab} showed the Stale draft band`).toBe(false);
	}

	async confirmAddGeneratorPanelClosed(tab: string) {
		const page = await this.pageOf(tab);
		await expect(
			page.getByRole("form", { name: "Add generators" }),
		).toBeHidden();
	}

	async confirmCannotAddComponents(tab: string) {
		const page = await this.pageOf(tab);
		const [first] = this.spec?.generators ?? [];
		await expect(cell(page, first?.name ?? "", "name")).toBeVisible();
		for (const name of [
			"Add a row",
			"Add generator",
			"More ways to add generators",
		])
			await expect(page.getByRole("button", { name })).toHaveCount(0);
	}

	async confirmCannotEditCapacity(tab: string, generator: string) {
		const page = await this.pageOf(tab);
		const target = cell(page, generator, "p_nom");
		await target.dblclick();
		await flushFrames(page);
		await expect(
			page.locator(".ag-popup-editor, .ag-cell-inline-editing"),
		).toHaveCount(0);
	}

	async confirmCannotSaveOrDiscard(tab: string) {
		const page = await this.pageOf(tab);
		for (const name of ["Save version", "Save and solve", "Discard"])
			await expect(page.getByRole("button", { name, exact: true })).toHaveCount(
				0,
			);
		await page.getByRole("button", { name: "Network menu" }).click();
		await expect(
			page.getByRole("menuitem", { name: "Make a copy…" }),
		).toBeVisible();
		await expect(
			page.getByRole("menuitem", { name: "Discard draft" }),
		).toHaveCount(0);
		await page.keyboard.press("Escape");
	}

	async confirmCanSelectRows(tab: string, generator: string) {
		const page = await this.pageOf(tab);
		await page
			.getByRole("row")
			.filter({ hasText: generator })
			.getByRole("checkbox")
			.first()
			.check({ timeout: 5_000 });
		const clear = page.getByRole("button", { name: "Clear selection" });
		await expect(clear).toBeVisible();
		await clear.click();
		await expect(clear).toBeHidden();
	}

	async confirmCannotRenameNetwork(tab: string) {
		const page = await this.pageOf(tab);
		const heading = page.getByRole("heading", { level: 1 });
		await expect(heading).toHaveText(this.network);
		await expect(heading.getByRole("button")).toHaveCount(0);
	}

	private buttonOf(page: Page, name: string): Locator {
		return page.getByRole("button", { name, exact: true });
	}

	async confirmSolveIs(tab: string, state: "enabled" | "disabled") {
		const solve = this.buttonOf(await this.pageOf(tab), "Solve");
		await (state === "enabled"
			? expect(solve).toBeEnabled()
			: expect(solve).toBeDisabled());
	}

	async confirmCancelSolveIs(tab: string, state: "enabled" | "disabled") {
		const cancel = this.buttonOf(await this.pageOf(tab), "Cancel solve");
		await (state === "enabled"
			? expect(cancel).toBeEnabled()
			: expect(cancel).toBeDisabled());
	}

	async confirmShowsNetworkName(tab: string, name: string) {
		const page = await this.pageOf(tab);
		await expect(page).toHaveURL(new RegExp(`/networks/${name}(/|$)`));
		await expect(page.getByRole("heading", { level: 1 })).toContainText(name);
	}

	private async seen(page: Page) {
		return page.evaluate(
			() =>
				(
					window as unknown as {
						conductorSeriesSeen?: Record<string, number>;
					}
				).conductorSeriesSeen ?? {},
		);
	}

	async confirmFollowedSeriesValues(
		reader: string,
		writer: string,
		values: readonly number[],
		within: number,
	): Promise<SeriesRefresh> {
		const readerPage = await this.pageOf(reader);
		const writerPage = await this.pageOf(writer);
		const keys = values.map(String);
		const missing = (shown: Record<string, number>) =>
			keys.filter((key) => !(key in shown));
		await expect
			.poll(async () => missing(await this.seen(readerPage)), {
				message: `the values ${reader} had not shown`,
				timeout: 3 * within,
			})
			.toEqual([]);
		const [read, written] = await Promise.all([
			this.seen(readerPage),
			this.seen(writerPage),
		]);
		const unwritten = missing(written);
		if (unwritten.length > 0)
			throw new Error(`${writer} recorded no time for ${unwritten.join(", ")}`);
		const lags = keys
			.map((key) => (read[key] ?? 0) - (written[key] ?? 0))
			.sort((a, b) => a - b);
		const times = keys.map((key) => written[key] ?? 0);
		const refresh = {
			typingMs: Math.max(...times) - Math.min(...times),
			medianLagMs: lags[Math.floor(lags.length / 2)] ?? 0,
			worstLagMs: lags.at(-1) ?? 0,
		};
		expect(
			refresh.worstLagMs,
			`the worst lag of ${reader} behind ${writer}, in ms`,
		).toBeLessThanOrEqual(within);
		return refresh;
	}
}
