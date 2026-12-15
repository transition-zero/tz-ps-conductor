import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
	DRAFT_RECOVERY_WAIT_MS,
	DRAFT_WRITE_PAUSE_MS,
} from "@/features/workflows/constants";
import {
	type Drafts,
	historyKey,
	slotAsFound,
	useWorkflowDrafts,
	type WorkflowSlots,
} from "@/features/workflows/use-workflow-drafts";
import { refuseLocalStorageWrites } from "@/test/local-storage";
import { waitFor } from "@/test/render";
import { anotherTab, holdElsewhere, withoutWebLocks } from "@/test/web-locks";
import { toast } from "@/ui/toast";

const form = (name: string) => ({ name, variables: [], steps: [] });

const KEY = "conductor:workflow-drafts";

const draft = (name: string): WorkflowSlots => ({
	draft: { form: form(name), edits: 0 },
});

// Another tab's write, which reaches this tab's store only through its storage event.
const writeFromOtherTab = (drafts: Drafts) =>
	localStorage.setItem(KEY, JSON.stringify({ state: { drafts }, version: 1 }));

const recoveryKeys = () =>
	Object.keys(localStorage).filter((key) => key.startsWith(`${KEY}:recovery:`));

const storedDrafts = () =>
	JSON.parse(localStorage.getItem(KEY) ?? "{}").state?.drafts;

describe("useWorkflowDrafts", () => {
	test("creates an empty draft with no version", async () => {
		// Act
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));

		// Assert
		expect(useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]).toEqual({
			draft: { form: form("raise-gas"), edits: 0 },
		});
	});

	test("never writes over a draft the name already has", async () => {
		// Arrange
		const { create } = useWorkflowDrafts.getState();
		await create("Demo", "raise-gas", form("raise-gas"));

		// Act
		const created = await create("Demo", "raise-gas", form("other"));

		// Assert
		expect(created).toBe(false);
		expect(
			useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.draft?.form,
		).toEqual(form("raise-gas"));
	});

	test("keeps an unsaved draft and a stored workflow's edits of one name apart", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: {
				"raise-gas": {
					...draft("raise-gas"),
					stored: { form: form("stored"), baseVersionId: "v7", edits: 2 },
				},
			},
		});
		await useWorkflowDrafts.persist.rehydrate();

		// Act
		await useWorkflowDrafts.getState().discard("Demo", "raise-gas", "draft");

		// Assert
		expect(useWorkflowDrafts.getState().drafts).toEqual({
			Demo: {
				"raise-gas": {
					stored: { form: form("stored"), baseVersionId: "v7", edits: 2 },
				},
			},
		});
		expect(storedDrafts()).toEqual(useWorkflowDrafts.getState().drafts);
	});

	test("reads a draft written before slots into the slot its version says", async () => {
		// Arrange
		localStorage.setItem(
			KEY,
			JSON.stringify({
				state: {
					drafts: {
						Demo: {
							"raise-gas": { form: form("raise-gas"), edits: 0 },
							other: { form: form("other"), baseVersionId: "v3", edits: 1 },
						},
					},
				},
				version: 0,
			}),
		);

		// Act
		await useWorkflowDrafts.persist.rehydrate();
		await useWorkflowDrafts.getState().create("Demo", "sweep", form("sweep"));

		// Assert
		expect(useWorkflowDrafts.getState().drafts.Demo).toEqual({
			"raise-gas": { draft: { form: form("raise-gas"), edits: 0 } },
			other: {
				stored: { form: form("other"), baseVersionId: "v3", edits: 1 },
			},
			sweep: { draft: { form: form("sweep"), edits: 0 } },
		});
		expect(JSON.parse(localStorage.getItem(KEY) ?? "{}").version).toBe(1);
	});

	test("keeps the drafts of a project named a/b apart from project a's", async () => {
		// Arrange
		const { create } = useWorkflowDrafts.getState();
		await create("a/b", "c", form("c"));
		await create("a", "b-c", form("b-c"));

		// Act
		const { drafts } = useWorkflowDrafts.getState();

		// Assert
		expect(Object.keys(drafts.a ?? {})).toEqual(["b-c"]);
		expect(Object.keys(drafts["a/b"] ?? {})).toEqual(["c"]);
	});

	test("discards a draft", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));

		// Act
		await useWorkflowDrafts.getState().discard("Demo", "raise-gas", "draft");

		// Assert
		expect(useWorkflowDrafts.getState().drafts).toEqual({});
	});

	test("discards a slot still as it was found", async () => {
		// Arrange
		const stored = { form: form("stored"), baseVersionId: "v7", edits: 2 };
		writeFromOtherTab({ Demo: { "raise-gas": { stored } } });
		await useWorkflowDrafts.persist.rehydrate();
		const found = slotAsFound(
			useWorkflowDrafts.getState().drafts,
			"Demo",
			"raise-gas",
			"stored",
		);

		// Act
		const discarded = await useWorkflowDrafts
			.getState()
			.discard("Demo", "raise-gas", "stored", found);

		// Assert
		expect(discarded).toBe(true);
		expect(storedDrafts()).toEqual({});
	});

	test("keeps a slot another tab changed since it was found", async () => {
		// Arrange
		const stored = { form: form("stored"), baseVersionId: "v7", edits: 2 };
		writeFromOtherTab({ Demo: { "raise-gas": { stored } } });
		await useWorkflowDrafts.persist.rehydrate();
		const found = slotAsFound(
			useWorkflowDrafts.getState().drafts,
			"Demo",
			"raise-gas",
			"stored",
		);
		const later = { ...stored, form: form("later"), edits: 3 };
		await anotherTab().locks.request(KEY, () =>
			writeFromOtherTab({ Demo: { "raise-gas": { stored: later } } }),
		);

		// Act
		const discarded = await useWorkflowDrafts
			.getState()
			.discard("Demo", "raise-gas", "stored", found);

		// Assert
		expect(discarded).toBe(false);
		expect(storedDrafts()).toEqual({
			Demo: { "raise-gas": { stored: later } },
		});
		expect(useWorkflowDrafts.getState().drafts).toEqual(storedDrafts());
	});

	test("keeps a slot another tab made after it was found empty", async () => {
		// Arrange
		const found = slotAsFound({}, "Demo", "raise-gas", "stored");
		const later = { form: form("later"), baseVersionId: "v7", edits: 1 };
		writeFromOtherTab({ Demo: { "raise-gas": { stored: later } } });

		// Act
		const discarded = await useWorkflowDrafts
			.getState()
			.discard("Demo", "raise-gas", "stored", found);

		// Assert
		expect(discarded).toBe(false);
		expect(useWorkflowDrafts.getState().drafts).toEqual({
			Demo: { "raise-gas": { stored: later } },
		});
	});

	test("keeps a draft across a reload", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		const stored = localStorage.getItem(KEY) ?? "";
		useWorkflowDrafts.setState({ drafts: {} });
		localStorage.setItem(KEY, stored);

		// Act
		await useWorkflowDrafts.persist.rehydrate();

		// Assert
		expect(
			useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"],
		).toBeDefined();
	});

	test("reads the draft another tab wrote", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		const other = {
			state: {
				drafts: {
					Demo: {
						"raise-gas": draft("raise-gas"),
						sweep: draft("sweep"),
					},
				},
			},
			version: 1,
		};
		localStorage.setItem(KEY, JSON.stringify(other));

		// Act
		window.dispatchEvent(
			new StorageEvent("storage", {
				key: KEY,
				newValue: JSON.stringify(other),
				storageArea: localStorage,
			}),
		);

		// Assert
		await expect
			.poll(() => Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {}))
			.toEqual(["raise-gas", "sweep"]);
	});

	test("keeps another tab's draft written before this tab heard of it", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: { "raise-gas": draft("raise-gas"), sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});

		// Act
		await useWorkflowDrafts
			.getState()
			.create("Demo", "cut-coal", form("cut-coal"));

		// Assert
		const expected = {
			Demo: ["raise-gas", "sweep", "cut-coal"],
			Other: ["retire"],
		};
		const names = (drafts: Record<string, object>) =>
			Object.fromEntries(
				Object.entries(drafts).map(([project, each]) => [
					project,
					Object.keys(each),
				]),
			);
		expect(names(useWorkflowDrafts.getState().drafts)).toEqual(expected);
		expect(names(storedDrafts())).toEqual(expected);
	});

	test("refuses a name another tab's draft took before this tab heard of it", async () => {
		// Arrange
		writeFromOtherTab({ Demo: { sweep: draft("sweep") } });

		// Act
		const created = await useWorkflowDrafts
			.getState()
			.create("Demo", "sweep", form("other"));

		// Assert
		expect(created).toBe(false);
		expect(storedDrafts().Demo.sweep.draft.form).toEqual(form("sweep"));
	});

	test("a discard keeps the drafts another tab wrote", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: { "raise-gas": draft("raise-gas"), sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});

		// Act
		await useWorkflowDrafts.getState().discard("Demo", "raise-gas", "draft");

		// Assert
		expect(storedDrafts()).toEqual({
			Demo: { sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});
		expect(useWorkflowDrafts.getState().drafts).toEqual(storedDrafts());
	});

	test("a project move keeps the drafts another tab wrote", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: { "raise-gas": draft("raise-gas"), sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});

		// Act
		await useWorkflowDrafts.getState().moveProject("Demo", "Demo v2");

		// Assert
		expect(storedDrafts()).toEqual({
			"Demo v2": { "raise-gas": draft("raise-gas"), sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});
	});

	test("dropping a project keeps the other projects' drafts, another tab's too", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: { "raise-gas": draft("raise-gas") },
			Other: { retire: draft("retire") },
		});

		// Act
		await useWorkflowDrafts.getState().dropProject("Demo");

		// Assert
		expect(storedDrafts()).toEqual({ Other: { retire: draft("retire") } });
		expect(useWorkflowDrafts.getState().drafts).toEqual(storedDrafts());
	});

	describe("after the browser refused an edit's write", () => {
		const refuseEdited = () => {
			const setItem = Storage.prototype.setItem;
			const refused = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key, value) {
					if (key === KEY && value.includes("edited"))
						throw new DOMException("Full.", "QuotaExceededError");
					setItem.call(this, key, value);
				});
			onTestFinished(() => refused.mockRestore());
		};

		const editRefused = async () => {
			await useWorkflowDrafts
				.getState()
				.create("Demo", "raise-gas", form("raise-gas"));
			refuseEdited();
			useWorkflowDrafts
				.getState()
				.edit("Demo", "raise-gas", "draft", (held) => ({
					...held,
					name: "edited",
				}));
			await useWorkflowDrafts.getState().flush();
		};

		test("a project move that cannot store the edit moves nothing", async () => {
			// Arrange
			await editRefused();

			// Act
			const moved = useWorkflowDrafts.getState().moveProject("Demo", "Demo v2");

			// Assert
			await expect(moved).rejects.toThrow();
			expect(storedDrafts()).toEqual({
				Demo: { "raise-gas": draft("raise-gas") },
			});
			expect(useWorkflowDrafts.getState().drafts).toEqual({
				Demo: { "raise-gas": { draft: { form: form("edited"), edits: 1 } } },
			});
		});

		test("dropping the project drops the edit too", async () => {
			// Arrange
			await editRefused();

			// Act
			await useWorkflowDrafts.getState().dropProject("Demo");
			await useWorkflowDrafts.getState().flush();

			// Assert
			expect(useWorkflowDrafts.getState().drafts).toEqual({});
			expect(storedDrafts()).toEqual({});
		});
	});

	test.each([
		["no edit", null],
		[
			"no cleanup",
			{ project: "Demo", name: "old", slot: "draft", expected: null },
		],
		[
			"a cleanup of no text",
			{ project: "Demo", name: "old", slot: "draft", expected: { a: 1 } },
		],
	])("skips a capture holding %s, and removes it", async (_, edit) => {
		// Arrange
		localStorage.setItem(
			`${KEY}:recovery:a-window:1`,
			JSON.stringify({ closedAt: 1, edits: [edit] }),
		);

		// Act
		const created = useWorkflowDrafts
			.getState()
			.create("Demo", "sweep", form("sweep"));

		// Assert
		await expect(created).resolves.toBe(true);
		expect(storedDrafts()).toEqual({ Demo: { sweep: draft("sweep") } });
		expect(recoveryKeys()).toEqual([]);
	});

	test.each([
		["the key removed", KEY],
		["storage cleared", null],
	])("forgets every draft when another tab leaves %s", async (_, key) => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		localStorage.removeItem(KEY);

		// Act
		window.dispatchEvent(
			new StorageEvent("storage", {
				key,
				newValue: null,
				storageArea: localStorage,
			}),
		);

		// Assert
		await expect.poll(() => useWorkflowDrafts.getState().drafts).toEqual({});
	});

	test("a create after another tab removed the key starts from no drafts", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		localStorage.removeItem(KEY);

		// Act
		await useWorkflowDrafts.getState().create("Demo", "sweep", form("sweep"));

		// Assert
		expect(Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {})).toEqual(
			["sweep"],
		);
	});

	test.each(["constructor", "toString", "__proto__"])(
		"keeps a draft named %s, in a project of that name too",
		async (name) => {
			// Arrange
			const { create } = useWorkflowDrafts.getState();
			await create("Demo", "raise-gas", form("raise-gas"));

			// Act
			const inDemo = await create("Demo", name, form(name));
			const inProject = await create(name, "raise-gas", form("raise-gas"));

			// Assert
			expect(inDemo).toBe(true);
			expect(inProject).toBe(true);
			const { drafts } = useWorkflowDrafts.getState();
			expect(Object.keys(drafts)).toEqual(["Demo", name]);
			expect(Object.keys(storedDrafts()[name])).toEqual(["raise-gas"]);
		},
	);

	test("a create waits for another tab's write, and keeps its draft", async () => {
		// Arrange
		let finish = () => {};
		let started = () => {};
		const holding = new Promise<void>((resolve) => {
			started = resolve;
		});
		const elsewhere = anotherTab().locks.request(KEY, async () => {
			started();
			const raw = localStorage.getItem(KEY);
			const drafts: Drafts = raw === null ? {} : JSON.parse(raw).state.drafts;
			await new Promise<void>((resolve) => {
				finish = resolve;
			});
			writeFromOtherTab({
				...drafts,
				Demo: { ...drafts.Demo, sweep: draft("sweep") },
			});
		});
		await holding;

		// Act
		const created = useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		finish();
		await elsewhere;

		// Assert
		expect(await created).toBe(true);
		expect(Object.keys(storedDrafts().Demo)).toEqual(["sweep", "raise-gas"]);
	});

	test("writes nothing when the draft is no longer wanted once the lock is free", async () => {
		// Arrange
		const release = holdElsewhere(KEY);
		await waitFor(async () =>
			expect((await navigator.locks.query()).held).toHaveLength(1),
		);
		const before = localStorage.getItem(KEY);
		let wanted = true;
		const created = useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"), () => wanted);
		wanted = false;

		// Act
		release();

		// Assert
		expect(await created).toBe(false);
		expect(useWorkflowDrafts.getState().drafts).toEqual({});
		expect(localStorage.getItem(KEY)).toBe(before);
	});

	test("refuses a create the browser cannot store, and keeps the drafts it had", async () => {
		// Arrange
		await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		const before = useWorkflowDrafts.getState().drafts;
		refuseLocalStorageWrites(KEY);

		// Act
		const created = useWorkflowDrafts
			.getState()
			.create("Demo", "sweep", form("sweep"));

		// Assert
		await expect(created).rejects.toThrow("Full.");
		expect(useWorkflowDrafts.getState().drafts).toBe(before);
		expect(Object.keys(storedDrafts().Demo)).toEqual(["raise-gas"]);
	});

	test("a create that stored its draft resolves though a later write would fail", async () => {
		// Arrange
		const setItem = Storage.prototype.setItem;
		let writes = 0;
		const once = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(function (this: Storage, key, value) {
				writes += 1;
				if (writes > 1) throw new DOMException("Full.", "QuotaExceededError");
				setItem.call(this, key, value);
			});
		onTestFinished(() => once.mockRestore());

		// Act
		const created = await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		once.mockRestore();

		// Assert
		expect(created).toBe(true);
		expect(writes).toBe(1);
		expect(Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {})).toEqual(
			["raise-gas"],
		);
		expect(Object.keys(storedDrafts().Demo)).toEqual(["raise-gas"]);
	});

	test("reads another tab's write only once no tab holds the lock", async () => {
		// Arrange
		const release = holdElsewhere(KEY);
		writeFromOtherTab({ Demo: { sweep: draft("sweep") } });
		window.dispatchEvent(
			new StorageEvent("storage", { key: KEY, storageArea: localStorage }),
		);
		await waitFor(async () =>
			expect((await navigator.locks.query()).pending).toHaveLength(1),
		);
		expect(useWorkflowDrafts.getState().drafts).toEqual({});

		// Act
		release();

		// Assert
		await expect
			.poll(() => Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {}))
			.toEqual(["sweep"]);
	});

	test("writes without the lock where the browser has none", async () => {
		// Arrange
		const restore = withoutWebLocks();

		// Act
		const created = await useWorkflowDrafts
			.getState()
			.create("Demo", "raise-gas", form("raise-gas"));
		restore();

		// Assert
		expect(created).toBe(true);
		expect(Object.keys(storedDrafts().Demo)).toEqual(["raise-gas"]);
	});

	describe("editing", () => {
		const renamed = (name: string) => (held: WorkflowForm) => ({
			...held,
			name,
		});

		const base = { form: form("raise-gas"), baseVersionId: "v7" };

		const editStored = (name: string, coalesce?: string) =>
			useWorkflowDrafts
				.getState()
				.edit("Demo", "raise-gas", "stored", renamed(name), {
					coalesce,
					base,
				});

		const fakeTimers = () => {
			vi.useFakeTimers();
			onTestFinished(() => {
				vi.useRealTimers();
			});
		};

		test("makes a stored workflow's draft on its first edit, on the version it was read at", () => {
			// Act
			editStored("edited");

			// Assert
			expect(useWorkflowDrafts.getState().drafts).toEqual({
				Demo: {
					"raise-gas": {
						stored: { form: form("edited"), baseVersionId: "v7", edits: 1 },
					},
				},
			});
		});

		test("keeps another window's newer slot over the unwritten one a discard was found at", async () => {
			// Arrange
			editStored("mine");
			const found = slotAsFound(
				useWorkflowDrafts.getState().drafts,
				"Demo",
				"raise-gas",
				"stored",
			);
			const later = { form: form("later"), baseVersionId: "v7", edits: 3 };
			await anotherTab().locks.request(KEY, () =>
				writeFromOtherTab({ Demo: { "raise-gas": { stored: later } } }),
			);

			// Act
			const discarded = await useWorkflowDrafts
				.getState()
				.discard("Demo", "raise-gas", "stored", found);
			await useWorkflowDrafts.getState().flush();

			// Assert
			expect(discarded).toBe(false);
			expect(storedDrafts()).toEqual({
				Demo: { "raise-gas": { stored: later } },
			});
			expect(useWorkflowDrafts.getState().drafts).toEqual(storedDrafts());
		});

		test("keeps this tab's edit made after a discard's slot was found", async () => {
			// Arrange
			editStored("found");
			await useWorkflowDrafts.getState().flush();
			const found = slotAsFound(
				useWorkflowDrafts.getState().drafts,
				"Demo",
				"raise-gas",
				"stored",
			);
			editStored("mine");

			// Act
			const discarded = await useWorkflowDrafts
				.getState()
				.discard("Demo", "raise-gas", "stored", found);
			await useWorkflowDrafts.getState().flush();

			// Assert
			expect(discarded).toBe(false);
			expect(storedDrafts().Demo["raise-gas"].stored.form).toEqual(
				form("mine"),
			);
		});

		test("writes a burst of edits to the browser once", async () => {
			// Arrange
			fakeTimers();
			const setItem = vi.spyOn(Storage.prototype, "setItem");
			onTestFinished(() => setItem.mockRestore());
			const draftWrites = () =>
				setItem.mock.calls.filter(([key]) => key === KEY).length;

			// Act
			for (const name of ["a", "b", "c", "d", "e"]) {
				editStored(name);
				await vi.advanceTimersByTimeAsync(100);
			}
			await vi.advanceTimersByTimeAsync(399);
			const before = draftWrites();
			await vi.advanceTimersByTimeAsync(1);

			// Assert
			expect(before).toBe(0);
			expect(draftWrites()).toBe(1);
			expect(storedDrafts().Demo["raise-gas"].stored.form).toEqual(form("e"));
		});

		test("keeps pending edits in the window's own recovery entry as the page closes, though another tab holds the lock", () => {
			// Arrange
			holdElsewhere(KEY);
			writeFromOtherTab({ Other: { retire: draft("retire") } });
			const before = localStorage.getItem(KEY);
			editStored("edited");

			// Act
			window.dispatchEvent(new Event("pagehide"));

			// Assert
			expect(localStorage.getItem(KEY)).toBe(before);
			expect(recoveryKeys()).toHaveLength(1);
		});

		test("captures a closing page's edits where the browser has no randomUUID", async () => {
			// Arrange
			vi.stubGlobal("crypto", {
				getRandomValues: crypto.getRandomValues.bind(crypto),
			});
			onTestFinished(() => {
				vi.unstubAllGlobals();
			});
			vi.resetModules();
			const fresh = await import("@/features/workflows/use-workflow-drafts");
			await fresh.workflowDraftsRecovered;
			fresh.useWorkflowDrafts
				.getState()
				.edit("Demo", "raise-gas", "stored", renamed("edited"), { base });

			// Act
			window.dispatchEvent(new Event("pagehide"));

			// Assert
			expect(recoveryKeys()).not.toHaveLength(0);
		});

		test("makes two undo steps of two edits under one key the clock puts out of order", async () => {
			// Arrange
			fakeTimers();
			editStored("a", "name");
			await vi.advanceTimersByTimeAsync(2000);
			vi.setSystemTime(Date.now() - 60_000);

			// Act
			editStored("b", "name");

			// Assert
			expect(
				useWorkflowDrafts.getState().history[
					historyKey("Demo", "raise-gas", "stored")
				]?.past,
			).toHaveLength(2);
		});

		test("a page restored after it closed does not write its captured edits over a newer one", async () => {
			// Arrange
			await useWorkflowDrafts.getState().create("Demo", "other", form("other"));
			editStored("mine");
			window.dispatchEvent(new Event("pagehide"));
			for (const key of recoveryKeys()) localStorage.removeItem(key);
			writeFromOtherTab({
				Demo: {
					other: draft("other"),
					"raise-gas": {
						stored: { form: form("newer"), baseVersionId: "v7", edits: 2 },
					},
				},
			});

			// Act
			useWorkflowDrafts
				.getState()
				.edit("Demo", "other", "draft", renamed("other edited"));
			await useWorkflowDrafts.getState().flush();

			// Assert
			expect(storedDrafts().Demo).toEqual({
				other: { draft: { form: form("other edited"), edits: 1 } },
				"raise-gas": {
					stored: { form: form("newer"), baseVersionId: "v7", edits: 2 },
				},
			});
		});

		test("recovers a closed window's edits on the next load, though another tab wrote over the key after it closed", async () => {
			// Arrange
			const release = holdElsewhere(KEY);
			await waitFor(async () =>
				expect((await navigator.locks.query()).held).toHaveLength(1),
			);
			editStored("edited");
			window.dispatchEvent(new Event("pagehide"));
			release();
			writeFromOtherTab({ Other: { retire: draft("retire") } });

			// Act
			vi.resetModules();
			await import("@/features/workflows/use-workflow-drafts");

			// Assert
			await expect
				.poll(() => storedDrafts())
				.toEqual({
					Other: { retire: draft("retire") },
					Demo: {
						"raise-gas": {
							stored: { form: form("edited"), baseVersionId: "v7", edits: 1 },
						},
					},
				});
			expect(recoveryKeys()).toEqual([]);
		});

		test("a locked write keeps the slot a window closing beside it recovered", async () => {
			// Arrange
			useWorkflowDrafts
				.getState()
				.edit("Demo", "raise-gas", "stored", renamed("mine"), { base });
			localStorage.setItem(
				`${KEY}:recovery:another-window:1`,
				JSON.stringify({
					closedAt: 1,
					edits: [
						{
							project: "Demo",
							name: "sweep",
							slot: "draft",
							draft: draft("sweep").draft,
						},
					],
				}),
			);

			// Act
			await useWorkflowDrafts.getState().flush();

			// Assert
			expect(Object.keys(storedDrafts().Demo)).toEqual(["sweep", "raise-gas"]);
			expect(recoveryKeys()).toEqual([]);
		});

		const capture = (
			key: string,
			closedAt: number,
			name: string,
			slot: "draft" | "stored" = "stored",
		) => {
			const raw = JSON.stringify({
				closedAt,
				edits: [
					{
						project: "Demo",
						name: "raise-gas",
						slot,
						draft: { form: form(name), baseVersionId: "v7", edits: 1 },
					},
				],
			});
			localStorage.setItem(`${KEY}:recovery:${key}`, raw);
			return raw;
		};

		test("merges another window's capture as it lands", async () => {
			// Arrange
			const raw = capture("other-window:1", 1, "recovered");

			// Act
			window.dispatchEvent(
				new StorageEvent("storage", {
					key: `${KEY}:recovery:other-window:1`,
					newValue: raw,
					storageArea: localStorage,
				}),
			);

			// Assert
			await expect
				.poll(
					() =>
						useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored
							?.form,
				)
				.toEqual(form("recovered"));
			expect(storedDrafts().Demo["raise-gas"].stored.form).toEqual(
				form("recovered"),
			);
			expect(recoveryKeys()).toEqual([]);
		});

		test("takes no edit before the load's recovery, and builds on what it recovered", async () => {
			// Arrange
			const release = holdElsewhere(KEY);
			await waitFor(async () =>
				expect((await navigator.locks.query()).held).toHaveLength(1),
			);
			capture("closed-window:1", 1, "recovered");
			vi.resetModules();
			const fresh = await import("@/features/workflows/use-workflow-drafts");
			const store = fresh.useWorkflowDrafts;
			const editTo = (name: string) =>
				store
					.getState()
					.edit("Demo", "raise-gas", "stored", renamed(name), { base });

			// Act
			editTo("early");
			const before = store.getState().drafts;
			release();
			await fresh.workflowDraftsRecovered;
			editTo("later");
			await store.getState().flush();

			// Assert
			expect(before).toEqual({});
			expect(store.getState().history).toMatchObject({
				[historyKey("Demo", "raise-gas", "stored")]: {
					past: [form("recovered")],
				},
			});
			expect(storedDrafts().Demo["raise-gas"].stored).toEqual({
				form: form("later"),
				baseVersionId: "v7",
				edits: 2,
			});
		});

		test("starts from the drafts stored while the load waited, though another window merged the captures first", async () => {
			// Arrange
			const release = holdElsewhere(KEY);
			await waitFor(async () =>
				expect((await navigator.locks.query()).held).toHaveLength(1),
			);
			vi.resetModules();
			const fresh = await import("@/features/workflows/use-workflow-drafts");
			writeFromOtherTab({
				Demo: {
					"raise-gas": {
						stored: { form: form("recovered"), baseVersionId: "v7", edits: 1 },
					},
				},
			});

			// Act
			release();
			await fresh.workflowDraftsRecovered;

			// Assert
			expect(fresh.useWorkflowDrafts.getState().drafts).toEqual(storedDrafts());
		});

		test("keeps the captures and starts from them when the load cannot store what it merged", async () => {
			// Arrange
			const release = holdElsewhere(KEY);
			await waitFor(async () =>
				expect((await navigator.locks.query()).held).toHaveLength(1),
			);
			capture("closed-window:1", 1, "recovered");
			refuseLocalStorageWrites(KEY);
			vi.resetModules();
			const fresh = await import("@/features/workflows/use-workflow-drafts");
			const { toast: freshToast } = await import("@/ui/toast");
			const add = vi.spyOn(freshToast, "add");
			onTestFinished(() => add.mockRestore());

			// Act
			release();
			await fresh.workflowDraftsRecovered;

			// Assert
			expect(
				fresh.useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored
					?.form,
			).toEqual(form("recovered"));
			expect(recoveryKeys()).toEqual([`${KEY}:recovery:closed-window:1`]);
			expect(add).toHaveBeenCalledWith(
				expect.objectContaining({
					title:
						"Could not keep your changes in this browser. They stay while this tab is open.",
				}),
			);
		});

		test("settles the load's recovery without merging when the lock never frees", async () => {
			// Arrange
			fakeTimers();
			holdElsewhere(KEY);
			await vi.advanceTimersByTimeAsync(0);
			capture("closed-window:1", 1, "recovered");
			vi.resetModules();
			const fresh = await import("@/features/workflows/use-workflow-drafts");
			let settled = false;
			void fresh.workflowDraftsRecovered.then(() => {
				settled = true;
			});

			// Act
			await vi.advanceTimersByTimeAsync(DRAFT_RECOVERY_WAIT_MS);

			// Assert
			expect(settled).toBe(true);
			expect(recoveryKeys()).toEqual([`${KEY}:recovery:closed-window:1`]);
			fresh.useWorkflowDrafts
				.getState()
				.edit("Demo", "sweep", "stored", renamed("mine"), { base });
			expect(
				fresh.useWorkflowDrafts.getState().drafts.Demo?.sweep,
			).toBeDefined();
		});

		test("merges two captures of one slot in the order their windows closed", async () => {
			// Arrange
			capture("a-window:1", 2, "newer");
			capture("b-window:1", 1, "older");

			// Act
			await useWorkflowDrafts.getState().create("Demo", "sweep", form("sweep"));

			// Assert
			expect(storedDrafts().Demo["raise-gas"].stored.form).toEqual(
				form("newer"),
			);
			expect(recoveryKeys()).toEqual([]);
		});

		test("keeps a capture written after the merge read it", async () => {
			// Arrange
			capture("a-window:1", 1, "merged");
			const setItem = Storage.prototype.setItem;
			const late = vi
				.spyOn(Storage.prototype, "setItem")
				.mockImplementation(function (this: Storage, key, value) {
					setItem.call(this, key, value);
					if (key === KEY) {
						late.mockRestore();
						capture("a-window:2", 2, "late");
					}
				});
			onTestFinished(() => late.mockRestore());

			// Act
			await useWorkflowDrafts.getState().create("Demo", "sweep", form("sweep"));

			// Assert
			expect(storedDrafts().Demo["raise-gas"].stored.form).toEqual(
				form("merged"),
			);
			expect(recoveryKeys()).toEqual([`${KEY}:recovery:a-window:2`]);
		});

		test("forgets the undo history of a draft another tab rewrote to the same form", async () => {
			// Arrange
			editStored("edited");
			await useWorkflowDrafts.getState().flush();
			writeFromOtherTab({
				Demo: {
					"raise-gas": {
						stored: { form: form("edited"), baseVersionId: "v7", edits: 3 },
					},
				},
			});
			await useWorkflowDrafts.persist.rehydrate();

			// Act
			useWorkflowDrafts.getState().undo("Demo", "raise-gas", "stored");

			// Assert
			expect(useWorkflowDrafts.getState().history).toEqual({});
			expect(
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored,
			).toMatchObject({ form: form("edited"), edits: 3 });
		});

		test("keeps no stored draft once every edit is undone, and can still redo", async () => {
			// Arrange
			editStored("edited");
			await useWorkflowDrafts.getState().flush();

			// Act
			useWorkflowDrafts.getState().undo("Demo", "raise-gas", "stored");
			await useWorkflowDrafts.getState().flush();
			const afterUndo = storedDrafts();
			useWorkflowDrafts.getState().redo("Demo", "raise-gas", "stored");

			// Assert
			expect(afterUndo).toEqual({});
			expect(useWorkflowDrafts.getState().drafts).toEqual({
				Demo: {
					"raise-gas": {
						stored: { form: form("edited"), baseVersionId: "v7", edits: 1 },
					},
				},
			});
		});

		test("keeps the undo history out of the browser", async () => {
			// Arrange
			editStored("a");
			editStored("b");

			// Act
			await useWorkflowDrafts.getState().flush();

			// Assert
			const raw = localStorage.getItem(KEY) ?? "";
			expect(raw).not.toMatch(/past|future|history|unwritten/);
			expect(
				useWorkflowDrafts.getState().history[
					historyKey("Demo", "raise-gas", "stored")
				]?.past,
			).toHaveLength(2);
		});

		test("keeps this tab's unwritten edits when another tab writes", async () => {
			// Arrange
			editStored("edited");
			writeFromOtherTab({ Other: { retire: draft("retire") } });

			// Act
			window.dispatchEvent(
				new StorageEvent("storage", { key: KEY, storageArea: localStorage }),
			);
			await expect
				.poll(() => Object.keys(useWorkflowDrafts.getState().drafts))
				.toEqual(["Other", "Demo"]);
			await useWorkflowDrafts.getState().flush();

			// Assert
			const expected = {
				Other: { retire: draft("retire") },
				Demo: {
					"raise-gas": {
						stored: { form: form("edited"), baseVersionId: "v7", edits: 1 },
					},
				},
			};
			expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
			expect(storedDrafts()).toEqual(expected);
		});

		test("forgets the undo history of a draft another tab rewrote", async () => {
			// Arrange
			editStored("edited");
			await useWorkflowDrafts.getState().flush();
			writeFromOtherTab({
				Demo: {
					"raise-gas": {
						stored: { form: form("theirs"), baseVersionId: "v7", edits: 3 },
					},
				},
			});

			// Act
			await useWorkflowDrafts.persist.rehydrate();

			// Assert
			const state = useWorkflowDrafts.getState();
			expect(state.drafts.Demo?.["raise-gas"]?.stored?.form).toEqual(
				form("theirs"),
			);
			expect(state.history).toEqual({});
		});

		test("keeps the edits in memory when the browser refuses the write", async () => {
			// Arrange
			const add = vi.spyOn(toast, "add");
			onTestFinished(() => add.mockRestore());
			refuseLocalStorageWrites(KEY);
			editStored("a");
			await useWorkflowDrafts.getState().flush();

			// Act
			editStored("b");
			await useWorkflowDrafts.getState().flush();

			// Assert
			expect(
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored?.form,
			).toEqual(form("b"));
			expect(add).toHaveBeenCalledTimes(1);
			expect(add).toHaveBeenCalledWith(
				expect.objectContaining({
					title:
						"Could not keep your changes in this browser. They stay while this tab is open.",
				}),
			);
		});

		test("undoes and redoes an edit", () => {
			// Arrange
			editStored("a");
			editStored("b");
			const { undo, redo } = useWorkflowDrafts.getState();

			// Act
			undo("Demo", "raise-gas", "stored");
			const undone =
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored;
			redo("Demo", "raise-gas", "stored");

			// Assert
			expect(undone).toMatchObject({ form: form("a"), edits: 1 });
			expect(
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored,
			).toMatchObject({ form: form("b"), edits: 2 });
		});

		describe("saving", () => {
			const sending = (slot: "draft" | "stored") => {
				const sent = useWorkflowDrafts
					.getState()
					.sending("Demo", "raise-gas", slot);
				if (sent === undefined) throw new Error("No slot to send.");
				return sent;
			};

			const editDraft = (name: string) =>
				useWorkflowDrafts
					.getState()
					.edit("Demo", "raise-gas", "draft", renamed(name));

			test("drops the slot once its form is saved", async () => {
				// Arrange
				await useWorkflowDrafts
					.getState()
					.create("Demo", "raise-gas", form("raise-gas"));
				editDraft("created");
				editStored("edited");
				const created = sending("draft");
				const edited = sending("stored");
				const { markSaved } = useWorkflowDrafts.getState();

				// Act
				await markSaved("Demo", "raise-gas", "draft", created, "v1");
				await markSaved("Demo", "raise-gas", "stored", edited, "v8");

				// Assert
				const state = useWorkflowDrafts.getState();
				expect(state.drafts).toEqual({});
				expect(state.history).toEqual({});
				expect(storedDrafts()).toEqual({});
			});

			test("keeps an edit made while the save was in flight", async () => {
				// Arrange
				editStored("a");
				editStored("b");
				const sent = sending("stored");
				editStored("c");

				// Act
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");

				// Assert
				const expected = {
					Demo: {
						"raise-gas": {
							stored: { form: form("c"), baseVersionId: "v8", edits: 1 },
						},
					},
				};
				expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
				expect(storedDrafts()).toEqual(expected);
			});

			test("moves a new workflow's edits made while creating it to the stored slot", async () => {
				// Arrange
				await useWorkflowDrafts
					.getState()
					.create("Demo", "raise-gas", form("raise-gas"));
				editDraft("created");
				const sent = sending("draft");
				editDraft("later");

				// Act
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "draft", sent, "v1");

				// Assert
				expect(useWorkflowDrafts.getState().drafts).toEqual({
					Demo: {
						"raise-gas": {
							stored: { form: form("later"), baseVersionId: "v1", edits: 1 },
						},
					},
				});
			});

			test("clears the undo history at a save", async () => {
				// Arrange
				editStored("a");
				const sent = sending("stored");
				editStored("b");

				// Act
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");
				useWorkflowDrafts.getState().undo("Demo", "raise-gas", "stored");

				// Assert
				expect(
					useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored,
				).toEqual({ form: form("b"), baseVersionId: "v8", edits: 1 });
				expect(useWorkflowDrafts.getState().history).toEqual({});
			});

			test("leaves another window's draft written during the save on its own version", async () => {
				// Arrange
				editStored("a");
				const sent = sending("stored");
				await useWorkflowDrafts.getState().flush();
				const theirs = { form: form("theirs"), baseVersionId: "v7", edits: 3 };
				writeFromOtherTab({ Demo: { "raise-gas": { stored: theirs } } });

				// Act
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");

				// Assert
				const expected = { Demo: { "raise-gas": { stored: theirs } } };
				expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
				expect(storedDrafts()).toEqual(expected);
			});

			test("leaves another window's edits made after this tab's on their version", async () => {
				// Arrange
				editStored("a");
				const sent = sending("stored");
				editStored("b");
				await useWorkflowDrafts.getState().flush();
				const theirs = { form: form("theirs"), baseVersionId: "v7", edits: 2 };
				writeFromOtherTab({ Demo: { "raise-gas": { stored: theirs } } });
				await useWorkflowDrafts.persist.rehydrate();

				// Act
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");

				// Assert
				expect(
					useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored,
				).toEqual(theirs);
			});

			test("writes no other workflow's edit made while the save waited over a newer copy another window wrote", async () => {
				// Arrange
				editStored("a");
				await useWorkflowDrafts.getState().flush();
				const sent = sending("stored");
				const release = holdElsewhere(KEY);
				await waitFor(async () =>
					expect((await navigator.locks.query()).held).toHaveLength(1),
				);
				const saved = useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");
				await waitFor(async () =>
					expect((await navigator.locks.query()).pending).toHaveLength(1),
				);
				useWorkflowDrafts
					.getState()
					.edit("Demo", "sweep", "stored", renamed("ours"), {
						base: { form: form("sweep"), baseVersionId: "v2" },
					});
				release();
				await saved;
				expect(storedDrafts().Demo.sweep.stored.form).toEqual(form("ours"));
				const newer = { form: form("newer"), baseVersionId: "v2", edits: 4 };
				writeFromOtherTab({ Demo: { sweep: { stored: newer } } });

				// Act
				await useWorkflowDrafts.getState().flush();

				// Assert
				expect(storedDrafts()).toEqual({ Demo: { sweep: { stored: newer } } });
			});

			test("a create leaves the stored slot the name already holds", async () => {
				// Arrange
				await useWorkflowDrafts
					.getState()
					.create("Demo", "raise-gas", form("raise-gas"));
				editDraft("created");
				const sent = sending("draft");
				editDraft("later");
				await useWorkflowDrafts.getState().flush();
				const older = { form: form("older"), baseVersionId: "v3", edits: 2 };
				writeFromOtherTab({
					Demo: {
						"raise-gas": { ...storedDrafts().Demo["raise-gas"], stored: older },
					},
				});

				// Act
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "draft", sent, "v1");

				// Assert
				expect(useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]).toEqual(
					{
						draft: { form: form("later"), edits: 2 },
						stored: older,
					},
				);
			});

			test("a create whose form is saved leaves the stored slot the name holds", async () => {
				// Arrange
				await useWorkflowDrafts
					.getState()
					.create("Demo", "raise-gas", form("raise-gas"));
				editDraft("created");
				const sent = sending("draft");
				await useWorkflowDrafts.getState().flush();
				const older = { form: form("older"), baseVersionId: "v3", edits: 2 };
				writeFromOtherTab({
					Demo: {
						"raise-gas": { ...storedDrafts().Demo["raise-gas"], stored: older },
					},
				});

				// Act
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "draft", sent, "v1");

				// Assert
				expect(useWorkflowDrafts.getState().drafts).toEqual({
					Demo: { "raise-gas": { stored: older } },
				});
			});

			test("keeps the save in memory, and says so, when the browser refuses it", async () => {
				// Arrange
				const add = vi.spyOn(toast, "add");
				onTestFinished(() => add.mockRestore());
				editStored("a");
				await useWorkflowDrafts.getState().flush();
				const sent = sending("stored");
				refuseLocalStorageWrites(KEY);

				// Act
				const saved = useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");

				// Assert
				await expect(saved).resolves.toBeUndefined();
				expect(useWorkflowDrafts.getState().drafts).toEqual({});
				expect(add).toHaveBeenCalledWith(
					expect.objectContaining({ type: "error" }),
				);
			});

			const refuseTheSave = async () => {
				editStored("a");
				await useWorkflowDrafts.getState().flush();
				const sent = sending("stored");
				const allow = refuseLocalStorageWrites(KEY);
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");
				allow();
			};

			const theirs = { form: form("theirs"), baseVersionId: "v7", edits: 3 };

			test("drops a refused save's cleanup at the next write once another window rewrote the slot", async () => {
				// Arrange
				await refuseTheSave();
				writeFromOtherTab({ Demo: { "raise-gas": { stored: theirs } } });

				// Act
				await useWorkflowDrafts.getState().flush();

				// Assert
				const expected = { Demo: { "raise-gas": { stored: theirs } } };
				expect(storedDrafts()).toEqual(expected);
				expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
			});

			test("a project move carries no refused save's cleanup once another window rewrote the slot", async () => {
				// Arrange
				await refuseTheSave();
				writeFromOtherTab({ Demo: { "raise-gas": { stored: theirs } } });
				const setItem = vi
					.spyOn(Storage.prototype, "setItem")
					.mockImplementationOnce(() => {
						throw new DOMException("Full.", "QuotaExceededError");
					});
				onTestFinished(() => setItem.mockRestore());

				// Act
				await useWorkflowDrafts.getState().moveProject("Demo", "Demo v2");

				// Assert
				expect(storedDrafts()).toEqual({
					"Demo v2": { "raise-gas": { stored: theirs } },
				});
			});

			test("writes a refused save's cleanup at the next write while the slot is as the save found it", async () => {
				// Arrange
				await refuseTheSave();

				// Act
				await useWorkflowDrafts.getState().flush();

				// Assert
				expect(storedDrafts()).toEqual({});
			});

			test("a capture recovers a refused save's cleanup only while the slot is as the save found it", async () => {
				// Arrange
				await refuseTheSave();
				writeFromOtherTab({ Demo: { "raise-gas": { stored: theirs } } });
				window.dispatchEvent(new Event("pagehide"));

				// Act
				vi.resetModules();
				await import("@/features/workflows/use-workflow-drafts");

				// Assert
				await expect.poll(() => recoveryKeys()).toEqual([]);
				expect(storedDrafts()).toEqual({
					Demo: { "raise-gas": { stored: theirs } },
				});
			});

			test("a capture recovers a refused save's cleanup when nothing rewrote the slot", async () => {
				// Arrange
				await refuseTheSave();
				window.dispatchEvent(new Event("pagehide"));

				// Act
				vi.resetModules();
				await import("@/features/workflows/use-workflow-drafts");

				// Assert
				await expect.poll(() => recoveryKeys()).toEqual([]);
				expect(storedDrafts()).toEqual({});
			});

			test("keeps the edits made while saving when the browser refused both writes and another window rewrote the slot", async () => {
				// Arrange
				editStored("a");
				await useWorkflowDrafts.getState().flush();
				const sent = sending("stored");
				const allow = refuseLocalStorageWrites(KEY);
				editStored("b");
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");
				allow();
				writeFromOtherTab({ Demo: { "raise-gas": { stored: theirs } } });

				// Act
				await useWorkflowDrafts.getState().flush();

				// Assert
				const expected = {
					Demo: {
						"raise-gas": {
							stored: { form: form("b"), baseVersionId: "v8", edits: 1 },
						},
					},
				};
				expect(storedDrafts()).toEqual(expected);
				expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
			});

			test("keeps the edits rebased after a refused save when another window rewrote the slot", async () => {
				// Arrange
				editStored("a");
				await useWorkflowDrafts.getState().flush();
				const sent = sending("stored");
				const allow = refuseLocalStorageWrites(KEY);
				editStored("b");
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "stored", sent, "v8");
				allow();
				useWorkflowDrafts.getState().rebase("Demo", "raise-gas", "v9");
				writeFromOtherTab({ Demo: { "raise-gas": { stored: theirs } } });

				// Act
				await useWorkflowDrafts.getState().flush();

				// Assert
				const expected = {
					Demo: {
						"raise-gas": {
							stored: { form: form("b"), baseVersionId: "v9", edits: 1 },
						},
					},
				};
				expect(storedDrafts()).toEqual(expected);
				expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
			});

			const refuseTheCreate = async () => {
				await useWorkflowDrafts
					.getState()
					.create("Demo", "raise-gas", form("raise-gas"));
				editDraft("created");
				const sent = sending("draft");
				editDraft("later");
				await useWorkflowDrafts.getState().flush();
				const allow = refuseLocalStorageWrites(KEY);
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "draft", sent, "v1");
				allow();
				const unsaved = storedDrafts().Demo["raise-gas"].draft;
				writeFromOtherTab({
					Demo: { "raise-gas": { draft: unsaved, stored: theirs } },
				});
				return unsaved;
			};

			test("keeps the new workflow's draft when another window took the stored slot a refused create moves it to", async () => {
				// Arrange
				const unsaved = await refuseTheCreate();

				// Act
				await useWorkflowDrafts.getState().flush();

				// Assert
				const expected = {
					Demo: { "raise-gas": { draft: unsaved, stored: theirs } },
				};
				expect(storedDrafts()).toEqual(expected);
				expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
			});

			test("a capture keeps the new workflow's draft when another window took the stored slot a refused create moves it to", async () => {
				// Arrange
				const unsaved = await refuseTheCreate();
				window.dispatchEvent(new Event("pagehide"));

				// Act
				vi.resetModules();
				await import("@/features/workflows/use-workflow-drafts");

				// Assert
				await expect.poll(() => recoveryKeys()).toEqual([]);
				expect(storedDrafts()).toEqual({
					Demo: { "raise-gas": { draft: unsaved, stored: theirs } },
				});
			});

			const refuseTheCreateAndItsLaterEdit = async () => {
				await useWorkflowDrafts
					.getState()
					.create("Demo", "raise-gas", form("raise-gas"));
				editDraft("created");
				await useWorkflowDrafts.getState().flush();
				const sent = sending("draft");
				const allow = refuseLocalStorageWrites(KEY);
				editDraft("later");
				await useWorkflowDrafts
					.getState()
					.markSaved("Demo", "raise-gas", "draft", sent, "v1");
				allow();
				writeFromOtherTab({
					Demo: {
						"raise-gas": {
							...storedDrafts().Demo["raise-gas"],
							stored: theirs,
						},
					},
				});
			};

			const later = { form: form("later"), edits: 2 };

			test("keeps the edit made while creating in the new workflow's draft when another window took the stored slot and the browser refused both writes", async () => {
				// Arrange
				await refuseTheCreateAndItsLaterEdit();

				// Act
				await useWorkflowDrafts.getState().flush();

				// Assert
				const expected = {
					Demo: { "raise-gas": { draft: later, stored: theirs } },
				};
				expect(storedDrafts()).toEqual(expected);
				expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
			});

			test("a capture keeps the edit made while creating in the new workflow's draft when another window took the stored slot and the browser refused both writes", async () => {
				// Arrange
				await refuseTheCreateAndItsLaterEdit();
				window.dispatchEvent(new Event("pagehide"));

				// Act
				vi.resetModules();
				await import("@/features/workflows/use-workflow-drafts");

				// Assert
				await expect.poll(() => recoveryKeys()).toEqual([]);
				expect(storedDrafts()).toEqual({
					Demo: { "raise-gas": { draft: later, stored: theirs } },
				});
			});

			test("rebases the stored slot onto a newer version", async () => {
				// Arrange
				fakeTimers();
				editStored("a");
				editStored("b");
				await useWorkflowDrafts.getState().flush();
				const setItem = vi.spyOn(Storage.prototype, "setItem");
				onTestFinished(() => setItem.mockRestore());

				// Act
				useWorkflowDrafts.getState().rebase("Demo", "raise-gas", "v8");
				await vi.advanceTimersByTimeAsync(DRAFT_WRITE_PAUSE_MS);

				// Assert
				const expected = { form: form("b"), baseVersionId: "v8", edits: 2 };
				expect(
					useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.stored,
				).toEqual(expected);
				expect(setItem.mock.calls.filter(([key]) => key === KEY)).toHaveLength(
					1,
				);
				expect(storedDrafts().Demo["raise-gas"].stored).toEqual(expected);
			});
		});
	});

	describe("moving a workflow", () => {
		const marked = (marker: string) => (held: WorkflowForm) => ({
			...held,
			variables: [{ name: marker } as WorkflowForm["variables"][number]],
		});

		const editStored = (marker: string, name = "raise-gas") =>
			useWorkflowDrafts
				.getState()
				.edit("Demo", name, "stored", marked(marker), {
					base: { form: form(name), baseVersionId: "v7" },
				});

		const stored = (name: string, marker: string, edits: number) => ({
			form: { ...form(name), variables: [{ name: marker }] },
			baseVersionId: "v7",
			edits,
		});

		const moveRaiseGas = (onto?: { from: string; to: string }) =>
			useWorkflowDrafts
				.getState()
				.moveWorkflow("Demo", "raise-gas", "raise-gas-price", "stored", onto);

		test("moves a stored workflow's changes to the new name", async () => {
			// Arrange
			editStored("a");
			editStored("b");
			await useWorkflowDrafts.getState().flush();

			// Act
			const moved = await moveRaiseGas();

			// Assert
			expect(moved).toBe("moved");
			const expected = {
				Demo: {
					"raise-gas-price": { stored: stored("raise-gas-price", "b", 2) },
				},
			};
			expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
			expect(storedDrafts()).toEqual(expected);
		});

		test("puts the moved changes on the rename's version", async () => {
			// Arrange
			editStored("a");

			// Act
			await moveRaiseGas({ from: "v7", to: "v8" });

			// Assert
			expect(
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas-price"]?.stored
					?.baseVersionId,
			).toBe("v8");
		});

		test("keeps the base of changes made on an older version", async () => {
			// Arrange
			editStored("a");

			// Act
			await moveRaiseGas({ from: "v8", to: "v9" });

			// Assert
			expect(
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas-price"]?.stored
					?.baseVersionId,
			).toBe("v7");
		});

		test("ends the undo history of moved changes", async () => {
			// Arrange
			editStored("a");
			editStored("b");

			// Act
			await moveRaiseGas();
			useWorkflowDrafts.getState().undo("Demo", "raise-gas-price", "stored");

			// Assert
			expect(
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas-price"]?.stored,
			).toEqual(stored("raise-gas-price", "b", 2));
		});

		test("moves only the slot it is asked to", async () => {
			// Arrange
			await useWorkflowDrafts
				.getState()
				.create("Demo", "raise-gas", form("raise-gas"));
			editStored("a");

			// Act
			await moveRaiseGas();

			// Assert
			expect(useWorkflowDrafts.getState().drafts).toEqual({
				Demo: {
					"raise-gas": draft("raise-gas"),
					"raise-gas-price": { stored: stored("raise-gas-price", "a", 1) },
				},
			});
		});

		test("keeps the changes under the old name when the new name holds some", async () => {
			// Arrange
			editStored("mine");
			editStored("theirs", "raise-gas-price");

			// Act
			const moved = await moveRaiseGas();

			// Assert
			expect(moved).toBe("kept");
			expect(useWorkflowDrafts.getState().drafts).toEqual({
				Demo: {
					"raise-gas": { stored: stored("raise-gas", "mine", 1) },
					"raise-gas-price": { stored: stored("raise-gas-price", "theirs", 1) },
				},
			});
		});

		test.each([
			["replaces changes it answers true for", true, "moved", "mine"],
			["keeps changes it answers false for", false, "kept", "theirs"],
		])("%s under the new name", async (_, isReplaced, answer, kept) => {
			// Arrange
			editStored("mine");
			editStored("theirs", "raise-gas-price");
			const asked: unknown[] = [];

			// Act
			const moved = await useWorkflowDrafts
				.getState()
				.moveWorkflow(
					"Demo",
					"raise-gas",
					"raise-gas-price",
					"stored",
					undefined,
					(held) => {
						asked.push(held);
						return isReplaced;
					},
				);

			// Assert
			expect(moved).toBe(answer);
			expect(asked).toEqual([stored("raise-gas-price", "theirs", 1)]);
			expect(
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas-price"]?.stored,
			).toEqual(stored("raise-gas-price", kept, 1));
		});

		test("keeps the changes made to the new name while the move waited for the lock", async () => {
			// Arrange
			editStored("mine");
			await useWorkflowDrafts.getState().flush();
			const release = holdElsewhere(KEY);
			await waitFor(async () =>
				expect((await navigator.locks.query()).held).toHaveLength(1),
			);
			const moving = moveRaiseGas();
			editStored("theirs", "raise-gas-price");

			// Act
			release();
			const moved = await moving;

			// Assert
			expect(moved).toBe("kept");
			expect(useWorkflowDrafts.getState().drafts).toEqual({
				Demo: {
					"raise-gas": { stored: stored("raise-gas", "mine", 1) },
					"raise-gas-price": { stored: stored("raise-gas-price", "theirs", 1) },
				},
			});
		});

		test("answers none when the old name holds no changes", async () => {
			// Act
			const moved = await moveRaiseGas();

			// Assert
			expect(moved).toBe("none");
			expect(useWorkflowDrafts.getState().drafts).toEqual({});
		});

		test.each([
			["drops changes under the new name it answers true for", true, undefined],
			[
				"keeps changes under the new name it answers false for",
				false,
				stored("raise-gas-price", "theirs", 1),
			],
		])("%s when the old name holds no changes", async (_, isReplaced, held) => {
			// Arrange
			editStored("theirs", "raise-gas-price");
			await useWorkflowDrafts.getState().flush();

			// Act
			const moved = await useWorkflowDrafts
				.getState()
				.moveWorkflow(
					"Demo",
					"raise-gas",
					"raise-gas-price",
					"stored",
					undefined,
					() => isReplaced,
				);

			// Assert
			expect(moved).toBe("none");
			expect(
				useWorkflowDrafts.getState().drafts.Demo?.["raise-gas-price"]?.stored,
			).toEqual(held);
			expect(storedDrafts().Demo?.["raise-gas-price"]?.stored).toEqual(held);
		});

		test("ends the old name's undo history when it holds no changes", async () => {
			// Arrange
			editStored("a");
			useWorkflowDrafts.getState().undo("Demo", "raise-gas", "stored");

			// Act
			const moved = await moveRaiseGas();
			useWorkflowDrafts.getState().redo("Demo", "raise-gas", "stored");

			// Assert
			expect(moved).toBe("none");
			expect(useWorkflowDrafts.getState().drafts).toEqual({});
		});

		test("moves this tab's unwritten changes", async () => {
			// Arrange
			editStored("a");
			await useWorkflowDrafts.getState().flush();
			editStored("b");

			// Act
			await moveRaiseGas();

			// Assert
			expect(storedDrafts()).toEqual({
				Demo: {
					"raise-gas-price": { stored: stored("raise-gas-price", "b", 2) },
				},
			});
		});

		test("changes nothing when the browser refuses the move", async () => {
			// Arrange
			editStored("a");
			await useWorkflowDrafts.getState().flush();
			refuseLocalStorageWrites(KEY);

			// Act
			const moved = moveRaiseGas();

			// Assert
			await expect(moved).rejects.toThrow();
			const expected = {
				Demo: { "raise-gas": { stored: stored("raise-gas", "a", 1) } },
			};
			expect(useWorkflowDrafts.getState().drafts).toEqual(expected);
			expect(storedDrafts()).toEqual(expected);
		});
	});
});
