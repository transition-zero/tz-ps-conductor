import { expect, test } from "vitest";
import { editField, emptyDraft } from "@/features/drafts/draft";
import {
	forgetNetworkOnDelete,
	forgetProjectOnDelete,
} from "@/features/drafts/forget-on-delete";
import {
	DRAFT_STORE,
	draftsSettled,
	loadDraft,
	readDraftRecord,
} from "@/features/drafts/store";
import { DEFAULT_CHARTS } from "@/features/visualisation/constants";
import { useChartLists } from "@/features/visualisation/use-chart-lists";
import "@/i18n";
import {
	refuseIndexedDbWrites,
	storedInIndexedDb,
	storeInIndexedDb,
} from "@/test/indexed-db";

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

test("a deleted network's draft and charts go, and its neighbours' stay", async () => {
	// Arrange
	useChartLists.setState({ lists: { gb: { zonal: [chart], nodal: [chart] } } });
	for (const key of ["gb/zonal", "gb/nodal"])
		storeInIndexedDb("conductor", DRAFT_STORE, key, draft);
	await loadDraft("gb", "zonal");
	expect(readDraftRecord("gb", "zonal")).toBeDefined();

	// Act
	await forgetNetworkOnDelete("gb", "zonal");
	await draftsSettled();

	// Assert
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, "gb/zonal"),
	).toBeUndefined();
	expect(readDraftRecord("gb", "zonal")).toBeUndefined();
	expect(storedInIndexedDb("conductor", DRAFT_STORE, "gb/nodal")).toBeDefined();
	expect(useChartLists.getState().lists).toEqual({ gb: { nodal: [chart] } });
});

test("a deleted project's drafts and charts go, and a project whose name starts the same keeps its own", async () => {
	// Arrange
	useChartLists.setState({
		lists: { gb: { zonal: [chart] }, gb2: { zonal: [chart] } },
	});
	for (const key of ["gb/zonal", "gb/nodal", "gb2/zonal"])
		storeInIndexedDb("conductor", DRAFT_STORE, key, draft);

	// Act
	await forgetProjectOnDelete("gb");
	await draftsSettled();

	// Assert
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, "gb/zonal"),
	).toBeUndefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, "gb/nodal"),
	).toBeUndefined();
	expect(
		storedInIndexedDb("conductor", DRAFT_STORE, "gb2/zonal"),
	).toBeDefined();
	expect(useChartLists.getState().lists).toEqual({ gb2: { zonal: [chart] } });
});

test("a deleted network's draft leaves the tab even when the browser refuses the delete", async () => {
	// Arrange
	storeInIndexedDb("conductor", DRAFT_STORE, "gb/zonal", draft);
	await loadDraft("gb", "zonal");
	const allow = refuseIndexedDbWrites();

	// Act
	await forgetNetworkOnDelete("gb", "zonal");
	await draftsSettled();
	allow();

	// Assert
	expect(readDraftRecord("gb", "zonal")).toBeUndefined();
});
