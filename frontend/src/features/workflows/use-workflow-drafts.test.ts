import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
	type Drafts,
	useWorkflowDrafts,
	type WorkflowSlots,
} from "@/features/workflows/use-workflow-drafts";
import { refuseLocalStorageWrites } from "@/test/local-storage";
import { waitFor } from "@/test/render";
import { anotherTab, holdElsewhere, withoutWebLocks } from "@/test/web-locks";

const form = (name: string) => ({ name, variables: [], steps: [] });

const KEY = "conductor:workflow-drafts";

const draft = (name: string): WorkflowSlots => ({
	draft: { form: form(name), edits: 0 },
});

// Another tab's write, which reaches this tab's store only through its storage event.
const writeFromOtherTab = (drafts: Drafts) =>
	localStorage.setItem(KEY, JSON.stringify({ state: { drafts }, version: 1 }));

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
});
