import { describe, expect, test } from "vitest";
import type { ReferrersOfComponent } from "#/sdk/generated/model/referrersOfComponent";
import {
	component,
	componentTypeDescription,
	field,
	fieldReference,
	portFamily,
} from "#/test/fixtures";
import {
	createComponent,
	type EntryKey,
	editField,
	emptyDraft,
} from "../draft/draft";
import { type DeleteReading, type DraftReferences, planDeletes } from "./plan";

const es3 = { type: "buses", name: "ES3" };
const ccgt = { type: "generators", name: "ES3-ccgt" };
const line = { type: "lines", name: "ES2-ES3" };
const unit = { type: "storage_units", name: "ES3-store" };

function referrers(
	key: EntryKey,
	overrides: Partial<ReferrersOfComponent> = {},
): ReferrersOfComponent {
	return {
		...key,
		required: [],
		cascade: [],
		advisory: [],
		...overrides,
	};
}

const ES3_READING: DeleteReading = {
	key: es3,
	referrers: referrers(es3, {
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
		referrers: referrers(ccgt),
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
			unsaved: false,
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

describe("the draft's own creates", () => {
	const REFERENCES: DraftReferences = {
		typeNames: new Map([
			["buses", "Bus"],
			["carriers", "Carrier"],
			["generators", "Generator"],
			["links", "Link"],
			["shapes", "Shape"],
		]),
		descriptions: new Map([
			[
				"generators",
				componentTypeDescription("Generator", "generators", {
					fields: [
						field("bus", { references: fieldReference("Bus") }),
						field("carrier", {
							references: fieldReference("Carrier", { strength: "advisory" }),
						}),
					],
				}),
			],
			[
				"links",
				componentTypeDescription("Link", "links", {
					fields: [
						field("bus0", { references: fieldReference("Bus") }),
						field("bus1", { references: fieldReference("Bus") }),
					],
					port_families: [
						portFamily("bus", "bus1", { references: fieldReference("Bus") }),
					],
				}),
			],
			[
				"shapes",
				componentTypeDescription("Shape", "shapes", {
					fields: [
						field("component", { value_type: "string" }),
						field("idx", {
							references: fieldReference("Bus", {
								component_types: [],
								type_from_field: "component",
							}),
						}),
					],
				}),
			],
		]),
	};

	const unreferenced = (key: {
		type: string;
		name: string;
	}): DeleteReading => ({
		key,
		referrers: referrers(key),
	});

	test("a create naming the target through a port-family member is removed, without a cascade", () => {
		// Arrange
		const draft = createComponent(emptyDraft("v-8"), "links", {
			name: "L-new",
			bus0: "gas",
			bus2: "ES3",
		});

		// Act
		const plan = planDeletes(draft, [unreferenced(es3)], [], REFERENCES);

		// Assert
		expect(plan.rows).toContainEqual({
			type: "links",
			name: "L-new",
			target: false,
			attributes: ["bus2"],
			edited: false,
			unsaved: true,
		});
		expect(plan.created).toEqual([{ type: "links", name: "L-new" }]);
		expect(plan.deletes).toEqual([{ key: es3, cascade: false, referrers: [] }]);
	});

	test("a create naming the target through a member the family's pattern matches is removed, though its suffix is no port number", () => {
		// Arrange
		const draft = createComponent(emptyDraft("v-8"), "tunnels", {
			name: "T-new",
			bus_north: "ES3",
			bus_2: "ES3",
		});
		const references: DraftReferences = {
			...REFERENCES,
			descriptions: new Map([
				...REFERENCES.descriptions,
				[
					"tunnels",
					componentTypeDescription("Tunnel", "tunnels", {
						fields: [field("bus_base", { references: fieldReference("Bus") })],
						port_families: [
							portFamily("bus_", "bus_base", {
								pattern: "^bus_(?:north|south)(?![\\s\\S])",
								references: fieldReference("Bus"),
							}),
						],
					}),
				],
			]),
		};

		// Act
		const plan = planDeletes(draft, [unreferenced(es3)], [], references);

		// Assert
		expect(plan.rows).toContainEqual(
			expect.objectContaining({ name: "T-new", attributes: ["bus_north"] }),
		);
	});

	test("a field whose type another field chooses names the target only when that field holds the target's type", () => {
		// Arrange
		let draft = createComponent(emptyDraft("v-8"), "shapes", {
			name: "on-bus",
			component: "Bus",
			idx: "ES3",
		});
		draft = createComponent(draft, "shapes", {
			name: "on-generator",
			component: "Generator",
			idx: "ES3",
		});

		// Act
		const plan = planDeletes(draft, [unreferenced(es3)], [], REFERENCES);

		// Assert
		expect(plan.created).toEqual([{ type: "shapes", name: "on-bus" }]);
	});

	test("an advisory reference leaves the create in the draft", () => {
		// Arrange
		const draft = createComponent(emptyDraft("v-8"), "generators", {
			name: "G-new",
			bus: "ES1",
			carrier: "solar",
		});

		// Act
		const plan = planDeletes(
			draft,
			[unreferenced({ type: "carriers", name: "solar" })],
			[],
			REFERENCES,
		);

		// Assert
		expect(plan.created).toEqual([]);
		expect(plan.rows.map((row) => row.name)).toEqual(["solar"]);
	});

	test("a create that requires another removed create goes with it, binding no attribute to the target", () => {
		// Arrange
		let draft = createComponent(emptyDraft("v-8"), "generators", {
			name: "G-new",
			bus: "ES3",
		});
		draft = createComponent(draft, "shapes", {
			name: "G-new-shape",
			component: "Generator",
			idx: "G-new",
		});

		// Act
		const plan = planDeletes(draft, [unreferenced(es3)], [], REFERENCES);

		// Assert
		expect(
			plan.rows.map(({ name, attributes, unsaved }) => ({
				name,
				attributes,
				unsaved,
			})),
		).toEqual([
			{ name: "ES3", attributes: [], unsaved: false },
			{ name: "G-new", attributes: ["bus"], unsaved: true },
			{ name: "G-new-shape", attributes: [], unsaved: true },
		]);
	});
});
