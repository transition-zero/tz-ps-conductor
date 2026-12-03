import { afterEach, expect, test, vi } from "vitest";
import { editField, emptyDraft } from "@/features/drafts/draft";
import {
	holdNetwork,
	holdProject,
	reserveDraft,
} from "@/features/drafts/draft-lock";
import {
	moveDraftOnRename,
	moveProjectDraftsOnRename,
} from "@/features/drafts/move-on-rename";
import { DRAFT_STORE, draftsSettled } from "@/features/drafts/store";
import { DEFAULT_CHARTS } from "@/features/visualisation/constants";
import {
	updateChart,
	useChartLists,
} from "@/features/visualisation/use-chart-lists";
import "@/i18n";
import { storedInIndexedDb, storeInIndexedDb } from "@/test/indexed-db";
import { toast } from "@/ui/toast";

// As the project's list renames: holding the old name's lock, with the new name's.
async function renameDraft(from: string, to: string) {
	const held = await holdNetwork(
		"gb",
		from,
		async () => {
			const reservation = await reserveDraft("gb", from, to);
			if (typeof reservation === "string") throw new Error(reservation);
			await moveDraftOnRename("gb", from, to, reservation);
		},
		true,
	);
	if (!held.ran) throw new Error(held.why);
}

const KEY = "conductor:chart-lists";
const [chart] = DEFAULT_CHARTS;
if (!chart) throw new Error("no default chart");
const { entries } = editField(
	emptyDraft("v7"),
	{ type: "generators", name: "g1" },
	"p_nom",
	20,
	undefined,
);
const draft = { baseVersion: "v7", entries, series: {} };

const saved = () => JSON.parse(localStorage.getItem(KEY) ?? "{}").state.lists;

afterEach(() => {
	vi.restoreAllMocks();
});

test("a rename that this browser will not save the charts for still moves the draft, and says so", async () => {
	// Arrange
	useChartLists.setState({ lists: { gb: { zonal: [chart] } } });
	storeInIndexedDb("conductor", DRAFT_STORE, "gb/zonal", draft);
	const add = vi.spyOn(toast, "add");
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new DOMException("full", "QuotaExceededError");
	});

	// Act
	await renameDraft("zonal", "nodal");
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "gb/nodal")).toBeDefined();
	expect(useChartLists.getState().lists.gb).toEqual({ nodal: [chart] });
	expect(add).toHaveBeenCalledWith(
		expect.objectContaining({ type: "warning" }),
	);
});

test("a chart change after a rename this browser would not save keeps the moved list", async () => {
	// Arrange
	useChartLists.setState({ lists: { gb: { zonal: [chart] } } });
	const refuse = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(() => {
			throw new DOMException("full", "QuotaExceededError");
		});
	await renameDraft("zonal", "nodal");
	await draftsSettled();
	refuse.mockRestore();

	// Act
	updateChart({ project: "gb", name: "nodal", framework: "pypsa" }, chart.id, {
		type: "bar",
	});

	// Assert
	expect(saved().gb).toEqual({ nodal: [{ ...chart, type: "bar" }] });
});

test("a project rename that this browser will not save the charts for still moves its drafts", async () => {
	// Arrange
	useChartLists.setState({ lists: { gb: { zonal: [chart] } } });
	storeInIndexedDb("conductor", DRAFT_STORE, "gb/zonal", draft);
	vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
		throw new DOMException("full", "QuotaExceededError");
	});

	// Act
	await holdProject("gb", (held) =>
		moveProjectDraftsOnRename("gb", "uk", held),
	);
	await draftsSettled();

	// Assert
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "uk/zonal")).toBeDefined();
	expect(useChartLists.getState().lists).toEqual({ uk: { zonal: [chart] } });
});

test("a project renamed onto the name of one that went drops that one's chart lists", async () => {
	// Arrange
	useChartLists.setState({ lists: { renamed: { zonal: [] } } });

	// Act
	await moveProjectDraftsOnRename("gb", "renamed");

	// Assert
	expect(useChartLists.getState().lists).toEqual({});
});

test("a rename keeps a chart change another tab saved and this tab has not yet heard of", async () => {
	// Arrange
	useChartLists.setState({ lists: { gb: { zonal: [chart] } } });
	const elsewhere = { ...chart, width: "half" as const };
	localStorage.setItem(
		KEY,
		JSON.stringify({
			state: { lists: { gb: { zonal: [elsewhere], other: [chart] } } },
			version: 1,
		}),
	);

	// Act
	await renameDraft("zonal", "nodal");

	// Assert
	expect(saved()).toEqual({ gb: { nodal: [elsewhere], other: [chart] } });
});

test("a chart change keeps a change another tab saved and this tab has not yet heard of", () => {
	// Arrange
	useChartLists.setState({ lists: { gb: { zonal: [chart] } } });
	localStorage.setItem(
		KEY,
		JSON.stringify({
			state: { lists: { gb: { zonal: [chart], other: [chart] } } },
			version: 1,
		}),
	);
	const owner = { project: "gb", name: "zonal", framework: "pypsa" };

	// Act
	updateChart(owner, chart.id, { width: "half" });

	// Assert
	expect(saved().gb.other).toEqual([chart]);
});
