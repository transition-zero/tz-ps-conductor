import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { expect, test } from "vitest";
import {
	controlFor,
	type ValueControlKind,
} from "@/features/workflows/value-control";

const of = (
	kind: WorkflowStepValueType["kind"],
	extra: Partial<WorkflowStepValueType> = {},
): WorkflowStepValueType => ({ kind, is_nullable: false, ...extra });

const flatModel = of("model", {
	fields: [
		{ name: "a", type: of("number") },
		{ name: "b", type: of("enum", { allowed_values: ["x"] }) },
	],
});

const nestedModel = of("model", {
	fields: [{ name: "inner", type: flatModel }],
});

test.each<
	[string, WorkflowStepValueType, WorkflowValue | undefined, ValueControlKind]
>([
	["an expression", of("expression"), "sum(x)", "expression"],
	["a boolean", of("boolean"), true, "boolean"],
	["a number", of("number"), 2, "number"],
	["a whole number", of("integer"), undefined, "number"],
	["a number set to none", of("number"), null, "number"],
	["a number set to text", of("number"), "Infinity", "json"],
	["a whole number set to a list", of("integer"), [1], "json"],
	["a text", of("string"), "gas", "text"],
	["an enum", of("enum", { allowed_values: ["a"] }), "a", "choice"],
	["a network reference", of("network_ref"), undefined, "network_ref"],
	["a bound change", of("bound_change"), { $set: 1 }, "bound_change"],
	["a list", of("list"), [1, 2], "list"],
	[
		"a tuple, whose length is fixed",
		of("tuple", { items: [of("integer"), of("integer")] }),
		[1, 2],
		"json",
	],
	[
		"a list of booleans",
		of("list", { items: [of("boolean")] }),
		undefined,
		"list",
	],
	["a list of models", of("list", { items: [flatModel] }), undefined, "json"],
	[
		"a tuple of two kinds",
		of("tuple", { items: [of("integer"), of("string")] }),
		undefined,
		"json",
	],
	["a model of plain fields", flatModel, { a: 1 }, "fields"],
	["a mapping", of("mapping"), { threads: 4 }, "mapping"],
	["attribute changes", of("attribute_changes"), undefined, "changes"],
	["a reference, for any type", of("number"), { $var: "x" }, "reference"],
	["a network", of("network"), undefined, "reference"],
	["a model of a nested model", nestedModel, undefined, "json"],
	["a mapping of a list", of("mapping"), { a: [1] }, "json"],
	["an unknown type", of("unknown"), 3, "json"],
])(
	"chooses the control a type and value call for: %s",
	(_, type, value, kind) => {
		// Act
		const chosen = controlFor(type, value);

		// Assert
		expect(chosen).toBe(kind);
	},
);
