import { describe, expect, test } from "vitest";
import type { ComponentReferrers } from "#/sdk/generated/model/componentReferrers";
import { component } from "#/test/fixtures";
import { editField, emptyDraft } from "../draft/draft";
import { type DeleteReading, planDeletes } from "./plan";

const es3 = { type: "buses", name: "ES3" };
const ccgt = { type: "generators", name: "ES3-ccgt" };
const line = { type: "lines", name: "ES2-ES3" };
const unit = { type: "storage_units", name: "ES3-store" };

function referrers(overrides: Partial<ComponentReferrers>): ComponentReferrers {
	return {
		version_id: "v-8",
		required: [],
		cascade: [],
		advisory: [],
		...overrides,
	};
}

const ES3_READING: DeleteReading = {
	key: es3,
	referrers: referrers({
		required: [
			{ ...ccgt, attribute: "bus" },
			{ ...line, attribute: "bus0" },
			{ ...line, attribute: "bus1" },
		],
		cascade: [ccgt, line, unit],
	}),
};

describe("several targets", () => {
	const ccgtReading: DeleteReading = {
		key: ccgt,
		referrers: referrers({}),
	};

	test("a target inside another's closure joins only through that cascade, whichever comes first", () => {
		// Act
		const before = planDeletes(emptyDraft("v-8"), [ccgtReading, ES3_READING]);
		const after = planDeletes(emptyDraft("v-8"), [ES3_READING, ccgtReading]);

		// Assert
		for (const plan of [before, after]) {
			expect(plan.deletes).toEqual([
				{ key: es3, cascade: true, referrers: [ccgt, line, unit] },
			]);
			expect(plan.rows.map((row) => row.name)).toEqual([
				"ES3",
				"ES3-ccgt",
				"ES2-ES3",
				"ES3-store",
			]);
		}
	});
});

describe("a draft that already moved a referrer", () => {
	test("keeps a referrer while any of its attributes still names the target", () => {
		// Arrange
		const draft = editField(
			emptyDraft("v-8"),
			line,
			"bus0",
			"ES1",
			component("Line", "ES2-ES3", { bus0: "ES3", bus1: "ES3" }),
		);

		// Act
		const plan = planDeletes(draft, [ES3_READING]);

		// Assert
		expect(plan.rows).toContainEqual({
			...line,
			target: false,
			attributes: ["bus1"],
			edited: true,
		});
	});

	test("drops the whole closure when no direct referrer is left", () => {
		// Arrange
		let draft = editField(
			emptyDraft("v-8"),
			ccgt,
			"bus",
			"ES1",
			component("Generator", "ES3-ccgt", { bus: "ES3" }),
		);
		const saved = component("Line", "ES2-ES3", { bus0: "ES3", bus1: "ES3" });
		draft = editField(draft, line, "bus0", "ES1", saved);
		draft = editField(draft, line, "bus1", "ES2", saved);

		// Act
		const plan = planDeletes(draft, [ES3_READING]);

		// Assert
		expect(plan.deletes).toEqual([{ key: es3, cascade: false, referrers: [] }]);
		expect(plan.rows.map((row) => row.name)).toEqual(["ES3"]);
	});
});
