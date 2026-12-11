import { describe, expect, test } from "vitest";
import {
	type Drafts,
	useWorkflowDrafts,
	type WorkflowDraft,
} from "@/features/workflows/use-workflow-drafts";

const form = (name: string) => ({ name, variables: [], steps: [] });

const KEY = "conductor:workflow-drafts";

const draft = (name: string): WorkflowDraft => ({ form: form(name), edits: 0 });

// Another tab's write, which reaches this tab's store only through its storage event.
const writeFromOtherTab = (drafts: Drafts) =>
	localStorage.setItem(KEY, JSON.stringify({ state: { drafts }, version: 0 }));

const storedDrafts = () =>
	JSON.parse(localStorage.getItem(KEY) ?? "{}").state?.drafts;

describe("useWorkflowDrafts", () => {
	test("creates an empty draft with no version", () => {
		// Act
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));

		// Assert
		expect(useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]).toEqual({
			form: form("raise-gas"),
			edits: 0,
		});
	});

	test("never writes over a draft the name already has", () => {
		// Arrange
		const { create } = useWorkflowDrafts.getState();
		create("Demo", "raise-gas", form("raise-gas"));

		// Act
		const created = create("Demo", "raise-gas", form("other"));

		// Assert
		expect(created).toBe(false);
		expect(
			useWorkflowDrafts.getState().drafts.Demo?.["raise-gas"]?.form,
		).toEqual(form("raise-gas"));
	});

	test("keeps the drafts of a project named a/b apart from project a's", () => {
		// Arrange
		const { create } = useWorkflowDrafts.getState();
		create("a/b", "c", form("c"));
		create("a", "b-c", form("b-c"));

		// Act
		const { drafts } = useWorkflowDrafts.getState();

		// Assert
		expect(Object.keys(drafts.a ?? {})).toEqual(["b-c"]);
		expect(Object.keys(drafts["a/b"] ?? {})).toEqual(["c"]);
	});

	test("discards a draft", () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));

		// Act
		useWorkflowDrafts.getState().discard("Demo", "raise-gas");

		// Assert
		expect(useWorkflowDrafts.getState().drafts).toEqual({});
	});

	test("keeps a draft across a reload", async () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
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
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
		const other = {
			state: {
				drafts: {
					Demo: {
						"raise-gas": { form: form("raise-gas"), edits: 0 },
						sweep: { form: form("sweep"), edits: 0 },
					},
				},
			},
			version: 0,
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

	test("keeps another tab's draft written before this tab heard of it", () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: { "raise-gas": draft("raise-gas"), sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});

		// Act
		useWorkflowDrafts.getState().create("Demo", "cut-coal", form("cut-coal"));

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

	test("refuses a name another tab's draft took before this tab heard of it", () => {
		// Arrange
		writeFromOtherTab({ Demo: { sweep: draft("sweep") } });

		// Act
		const created = useWorkflowDrafts
			.getState()
			.create("Demo", "sweep", form("other"));

		// Assert
		expect(created).toBe(false);
		expect(storedDrafts().Demo.sweep.form).toEqual(form("sweep"));
	});

	test("a discard keeps the drafts another tab wrote", () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: { "raise-gas": draft("raise-gas"), sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});

		// Act
		useWorkflowDrafts.getState().discard("Demo", "raise-gas");

		// Assert
		expect(storedDrafts()).toEqual({
			Demo: { sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});
		expect(useWorkflowDrafts.getState().drafts).toEqual(storedDrafts());
	});

	test("a project move keeps the drafts another tab wrote", () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: { "raise-gas": draft("raise-gas"), sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});

		// Act
		useWorkflowDrafts.getState().moveProject("Demo", "Demo v2");

		// Assert
		expect(storedDrafts()).toEqual({
			"Demo v2": { "raise-gas": draft("raise-gas"), sweep: draft("sweep") },
			Other: { retire: draft("retire") },
		});
	});

	test("dropping a project keeps the other projects' drafts, another tab's too", () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
		writeFromOtherTab({
			Demo: { "raise-gas": draft("raise-gas") },
			Other: { retire: draft("retire") },
		});

		// Act
		useWorkflowDrafts.getState().dropProject("Demo");

		// Assert
		expect(storedDrafts()).toEqual({ Other: { retire: draft("retire") } });
		expect(useWorkflowDrafts.getState().drafts).toEqual(storedDrafts());
	});

	test.each([
		["the key removed", KEY],
		["storage cleared", null],
	])("forgets every draft when another tab leaves %s", async (_, key) => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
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

	test("a create after another tab removed the key starts from no drafts", () => {
		// Arrange
		useWorkflowDrafts.getState().create("Demo", "raise-gas", form("raise-gas"));
		localStorage.removeItem(KEY);

		// Act
		useWorkflowDrafts.getState().create("Demo", "sweep", form("sweep"));

		// Assert
		expect(Object.keys(useWorkflowDrafts.getState().drafts.Demo ?? {})).toEqual(
			["sweep"],
		);
	});

	test.each(["constructor", "toString", "__proto__"])(
		"keeps a draft named %s, in a project of that name too",
		(name) => {
			// Arrange
			const { create } = useWorkflowDrafts.getState();
			create("Demo", "raise-gas", form("raise-gas"));

			// Act
			const inDemo = create("Demo", name, form(name));
			const inProject = create(name, "raise-gas", form("raise-gas"));

			// Assert
			expect(inDemo).toBe(true);
			expect(inProject).toBe(true);
			const { drafts } = useWorkflowDrafts.getState();
			expect(Object.keys(drafts)).toEqual(["Demo", name]);
			expect(Object.keys(storedDrafts()[name])).toEqual(["raise-gas"]);
		},
	);
});
