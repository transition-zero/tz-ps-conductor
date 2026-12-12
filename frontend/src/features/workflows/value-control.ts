import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { readReference } from "@/features/workflows/values";

export type ValueControlKind =
	| "reference"
	| "expression"
	| "boolean"
	| "number"
	| "text"
	| "choice"
	| "network_ref"
	| "bound_change"
	| "list"
	| "fields"
	| "mapping"
	| "changes"
	| "json";

// A model of plain fields is a row of its own controls; anything else opens as JSON.
const FLAT_KINDS = new Set(["string", "number", "integer", "boolean", "enum"]);

// A list of these is a row of items; a list of anything else opens as JSON.
const ITEM_KINDS = new Set([
	"string",
	"number",
	"integer",
	"boolean",
	"enum",
	"unknown",
]);

const isScalar = (value: unknown) =>
	["string", "number", "boolean"].includes(typeof value);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The control a value of `type` edits with; a value that reads something is a reference. */
export function controlFor(
	type: WorkflowStepValueType,
	value: WorkflowValue | undefined,
): ValueControlKind {
	if (readReference(value) !== undefined || type.kind === "network")
		return "reference";
	switch (type.kind) {
		case "expression":
			return "expression";
		case "boolean":
			return "boolean";
		case "number":
		case "integer":
			return value == null || typeof value === "number" ? "number" : "json";
		case "string":
			return "text";
		case "enum":
			return "choice";
		case "network_ref":
			return "network_ref";
		case "bound_change":
			return "bound_change";
		case "attribute_changes":
			return "changes";
		// A tuple's length is fixed, which a list's add and remove would break.
		case "list": {
			const kinds = new Set((type.items ?? []).map((item) => item.kind));
			return [...kinds].every((kind) => ITEM_KINDS.has(kind)) &&
				kinds.size <= 1 &&
				(value == null || (Array.isArray(value) && value.every(isScalar)))
				? "list"
				: "json";
		}
		case "model":
			return (type.fields ?? []).every((field) =>
				FLAT_KINDS.has(field.type.kind),
			) &&
				(value == null || isPlainObject(value))
				? "fields"
				: "json";
		case "mapping":
			return value == null ||
				(isPlainObject(value) && Object.values(value).every(isScalar))
				? "mapping"
				: "json";
		default:
			return "json";
	}
}
