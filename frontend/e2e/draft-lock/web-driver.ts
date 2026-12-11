import {
	type APIRequestContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";
import type { DraftLockDriver, NetworkSpec } from "./driver";

const SERIES_ATTRIBUTE = "p_max_pu";

const hoursFrom = (count: number) =>
	Array.from({ length: count }, (_, at) => {
		const day = new Date(Date.UTC(2030, 0, 1 + Math.floor(at / 24)));
		return `${day.toISOString().slice(0, 10)}T${String(at % 24).padStart(2, "0")}:00`;
	});

const thousands = (value: number) => value.toLocaleString("en-US");

// Anchored, and not followed by more digits, so 950 is not 1,950. An edited cell reads
// "Edited in your draft" before its number.
const capacityText = (value: number) =>
	new RegExp(`^(?:Edited in your draft)?${thousands(value)}(?![\\d,.])`);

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

// Run in the page before its scripts. It reads the nodes each mutation adds, not the live
// document, so a band that is added and removed within one batch is still seen.
function watchStaleDraft() {
	const seen = { stale: false };
	Object.defineProperty(window, "conductorStaleDraftSeen", {
		get: () => seen.stale,
	});
	const band = 'section[aria-label="Stale draft"]';
	new MutationObserver((records) => {
		for (const record of records)
			for (const node of record.addedNodes)
				if (
					node instanceof Element &&
					(node.matches(band) || node.querySelector(band))
				)
					seen.stale = true;
	}).observe(document, { childList: true, subtree: true });
}

interface CellSeen {
	value: string;
	edited: boolean;
	at: number;
}

// Notes each series cell's value and when it first showed, by column and timestep, on
// the clock the channel recorder shares.
function recordSeriesCells() {
	const cells: Record<string, CellSeen[]> = {};
	Object.defineProperty(window, "conductorSeriesCells", { value: cells });
	const scan = () => {
		const at = performance.timeOrigin + performance.now();
		for (const each of document.querySelectorAll(
			'[role="grid"][aria-label="Values"] [role="gridcell"][col-id^="c:"]',
		)) {
			const step = each.closest("[row-id]")?.getAttribute("row-id");
			const column = each.getAttribute("col-id");
			const found = /^([\d.]+)(Edited in your draft)?/.exec(
				each.textContent ?? "",
			);
			if (step == null || column == null || found === null) continue;
			const key = `${column}@${step}`;
			const seen = cells[key] ?? [];
			cells[key] = seen;
			const value = found[1] ?? "";
			const edited = found[2] !== undefined;
			const last = seen.at(-1);
			if (last?.value !== value || last.edited !== edited)
				seen.push({ value, edited, at });
		}
	};
	new MutationObserver(scan).observe(document, {
		childList: true,
		subtree: true,
		characterData: true,
	});
	scan();
}

// What a draft's keys in the drafts store are, read without writing.
function storedDraftKeys() {
	return new Promise<string[]>((resolve, reject) => {
		const opened = indexedDB.open("conductor");
		opened.onerror = () => reject(opened.error);
		opened.onsuccess = () => {
			const database = opened.result;
			const read = database
				.transaction("drafts")
				.objectStore("drafts")
				.getAllKeys();
			read.onerror = () => reject(read.error);
			read.onsuccess = () => {
				database.close();
				resolve(read.result.map(String));
			};
		};
	});
}

const draftKeyOf = (url: string) => {
	const found = /\/projects\/([^/]+)\/networks\/([^/?#]+)/.exec(
		new URL(url).pathname,
	);
	return `${decodeURIComponent(found?.[1] ?? "")}/${decodeURIComponent(found?.[2] ?? "")}`;
};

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
// The longest a burst of typing may leave between two edits, or the lag measured after it
// is of a workload that was not fast.
const BURST_MAX_GAP_MS = 1_000;

function rejectAfter(ms: number, message: string) {
	return new Promise<never>((_, reject) =>
		setTimeout(() => reject(new Error(message)), ms),
	);
}

export class WebDriver implements DraftLockDriver {
	private readonly pages = new Map<string, Page>();
	private fixtureTaken = false;
	private readonly held = new Map<string, Held>();
	private readonly takingOver = new Map<string, string>();
	private readonly formerNames: string[] = [];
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

	async reloads(tab: string) {
		const page = await this.pageOf(tab);
		await page.reload();
		const [first] = this.spec?.generators ?? [];
		await expect(cell(page, first?.name ?? "", "name")).toBeVisible();
	}

	// Chromium reports every page of a context as visible, so the page's own
	// visibility state is overridden and its listeners told.
	async hides(tab: string) {
		await (await this.pageOf(tab)).evaluate(() => {
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => "hidden",
			});
			Object.defineProperty(document, "hidden", {
				configurable: true,
				get: () => true,
			});
			document.dispatchEvent(new Event("visibilitychange"));
		});
	}

	async shows(tab: string) {
		await (await this.pageOf(tab)).evaluate(() => {
			Reflect.deleteProperty(document, "visibilityState");
			Reflect.deleteProperty(document, "hidden");
			document.dispatchEvent(new Event("visibilitychange"));
		});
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
		await expect(target).toHaveText(capacityText(capacity));
	}

	async startsEditingCapacity(
		tab: string,
		{ generator, capacity }: { generator: string; capacity: number },
	) {
		const page = await this.pageOf(tab);
		await cell(page, generator, "p_nom").dblclick();
		const input = page.locator(".ag-popup-editor").getByRole("textbox");
		await input.fill(String(capacity));
		await expect(input).toHaveValue(String(capacity));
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
		this.formerNames.push(this.network);
		this.network = to;
		this.versionAtStart += 1;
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
		this.formerNames.push(this.network);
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
		this.takingOver.set(tab, draftKeyOf(page.url()));
		await takeOverButton(page).click();
		await expect(takeOverButton(page)).toBeDisabled();
	}

	async typesARunOfSeriesValues(tab: string, values: readonly number[]) {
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
		await (await this.pageOf(tab)).evaluate(recordSeriesCells);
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
		const key = this.takingOver.get(tab);
		expect(key, `the network ${tab} started taking over`).toBeDefined();
		const about = (entry: ChannelEntry, kind: string) =>
			channelKind(entry) === kind &&
			(entry.data as { key?: string }).key === key;
		const askedFor = (log: ChannelEntry[]) =>
			log.find((entry) => about(entry, "release"))?.data as
				| { id: string }
				| undefined;
		const abandonedAt = (log: ChannelEntry[]) =>
			log.findIndex(
				(entry) =>
					about(entry, "abandoned") &&
					((entry.data as { ids?: string[] }).ids ?? []).includes(
						askedFor(log)?.id ?? "",
					),
			);
		await expect
			.poll(async () => abandonedAt(await this.channelLog(page)) >= 0, {
				message: `${tab} ending its Take over of ${key}`,
			})
			.toBe(true);
		const log = await this.channelLog(page);
		const asked = log.findIndex((entry) => about(entry, "release"));
		const renamed = log.findIndex((entry) => about(entry, "renamed"));
		expect(renamed, `${key} being renamed after ${tab} asked`).toBeGreaterThan(
			asked,
		);
		expect(
			abandonedAt(log),
			`${tab} ending its request after ${key} was renamed`,
		).toBeGreaterThan(renamed);
	}

	async confirmShowsCapacity(
		tab: string,
		{ generator, capacity }: { generator: string; capacity: number },
	) {
		const page = await this.pageOf(tab);
		await expect(cell(page, generator, "p_nom")).toHaveText(
			capacityText(capacity),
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
				new RegExp(
					`^V${this.versionAtStart + afterSaves}(?: · .+)?, open versions$`,
				),
			),
		).toBeVisible();
	}

	async confirmShowsStaleDraft(tab: string, changes: number) {
		const page = await this.pageOf(tab);
		const sits = changes === 1 ? "change sits" : "changes sit";
		await expect(
			page.getByRole("region", { name: "Stale draft" }),
		).toContainText(`Your ${changes} ${sits} on v${this.versionAtStart}`);
		const seen = await page.evaluate(
			() =>
				(window as unknown as { conductorStaleDraftSeen: boolean })
					.conductorStaleDraftSeen,
		);
		expect(seen, `the watcher on ${tab} seeing the Stale draft band`).toBe(
			true,
		);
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
			"Add a generator",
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
		await versionChip(page, /, open versions$/).click();
		await expect(
			page.getByRole("menuitem", { name: "Take over" }),
		).toBeVisible();
		await expect(
			page.getByRole("menuitem", { name: "Discard", exact: true }),
		).toHaveCount(0);
		await page.keyboard.press("Escape");
	}

	async confirmCanAddComponents(tab: string) {
		const page = await this.pageOf(tab);
		for (const name of [
			"Add a generator",
			"Add generator",
			"More ways to add generators",
		]) {
			const button = page.getByRole("button", { name }).first();
			await expect(button).toBeVisible();
			await expect(button).toBeEnabled();
		}
	}

	async confirmCanSaveOrDiscard(tab: string) {
		const page = await this.pageOf(tab);
		for (const name of ["Save version", "Save and solve", "Discard"]) {
			const button = page.getByRole("button", { name, exact: true }).first();
			await expect(button).toBeVisible();
			await expect(button).toBeEnabled();
		}
		await page.getByRole("button", { name: "Network menu" }).click();
		const discardDraft = page.getByRole("menuitem", { name: "Discard draft" });
		await expect(discardDraft).toBeVisible();
		await expect(discardDraft).toBeEnabled();
		await page.keyboard.press("Escape");
		await versionChip(page, /, open versions$/).click();
		const discard = page.getByRole("menuitem", {
			name: "Discard",
			exact: true,
		});
		await expect(discard).toBeVisible();
		await expect(discard).toBeEnabled();
		await expect(page.getByRole("menuitem", { name: "Take over" })).toHaveCount(
			0,
		);
		await page.keyboard.press("Escape");
	}

	async confirmDraftMovedNotCopied(tab: string) {
		const page = await this.pageOf(tab);
		const project = this.spec?.project;
		await expect
			.poll(
				async () => {
					const keys = await page.evaluate(storedDraftKeys);
					expect(keys, `the drafts stored under ${this.network}`).toContain(
						`${project}/${this.network}`,
					);
					for (const former of this.formerNames)
						expect(keys, `the draft left under ${former}`).not.toContain(
							`${project}/${former}`,
						);
					return true;
				},
				{ message: `the draft moved to ${this.network}` },
			)
			.toBe(true);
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

	async confirmCanRenameNetwork(tab: string) {
		const page = await this.pageOf(tab);
		await expect(
			page
				.getByRole("heading", { level: 1 })
				.getByRole("button", { name: this.network }),
		).toBeVisible();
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

	private seriesCells(page: Page) {
		return page.evaluate(
			() =>
				(
					window as unknown as {
						conductorSeriesCells?: Record<string, CellSeen[]>;
					}
				).conductorSeriesCells ?? {},
		);
	}

	async confirmFollowedTheRunOfSeriesValues(
		reader: string,
		writer: string,
		values: readonly number[],
		within: number,
	) {
		const [first] = this.spec?.generators ?? [];
		const readerPage = await this.pageOf(reader);
		const writerPage = await this.pageOf(writer);
		for (const page of [readerPage, writerPage])
			for (const [step, value] of values.entries())
				await expect(seriesCell(page, step, first?.name ?? "")).toHaveText(
					new RegExp(
						`^${String(value).replace(".", "\\.")}\\s*Edited in your draft$`,
					),
					{ timeout: 3 * within },
				);
		const [read, written] = await Promise.all([
			this.seriesCells(readerPage),
			this.seriesCells(writerPage),
		]);
		const firstShown = (seen: Record<string, CellSeen[]>, step: number) => {
			const key = `c:${first?.name}@${step}`;
			const typed = String(values[step]);
			const found = seen[key]?.find(
				(each) => each.edited && each.value === typed,
			);
			if (found === undefined) throw new Error(`no time recorded for ${key}`);
			return found.at;
		};
		const writerShown = values.map((_, step) => firstShown(written, step));
		const readerShown = values.map((_, step) => firstShown(read, step));
		const gaps = writerShown
			.slice(1)
			.map((at, index) => at - (writerShown[index] ?? 0));
		const widest = Math.max(...gaps);
		if (widest > BURST_MAX_GAP_MS)
			throw new Error(
				`Workload failure: ${writer} left ${Math.round(widest)} ms between two edits, over the ${BURST_MAX_GAP_MS} ms a burst allows, so the lag measured after it means nothing.`,
			);
		const lags = readerShown
			.map((shown, step) => shown - (writerShown[step] ?? 0))
			.sort((a, b) => a - b);
		expect(
			readerShown[0] ?? 0,
			`when ${reader} showed the first value, before ${writer} showed the last`,
		).toBeLessThan(writerShown.at(-1) ?? 0);
		const worst = lags.at(-1) ?? 0;
		expect(
			worst,
			`the worst lag of ${reader} behind ${writer}'s own grid, in ms`,
		).toBeLessThanOrEqual(within);
		const median = (numbers: number[]) =>
			Math.round(
				[...numbers].sort((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? 0,
			);
		test.info().annotations.push({
			type: "reader refresh",
			description: `${values.length} values on a year of steps, one edit shown every ${median(gaps)} ms at the median and ${Math.round(widest)} ms at most (${Math.round((writerShown.at(-1) ?? 0) - (writerShown[0] ?? 0))} ms in all); the reader lagged behind the writer's grid by ${median(lags)} ms at the median and ${Math.round(worst)} ms at worst`,
		});
	}
}
