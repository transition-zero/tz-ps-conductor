import type { WorkflowStepValueType } from "@tz-ps-conductor/sdk/generated/model/workflowStepValueType";
import type { WorkflowValue } from "@tz-ps-conductor/sdk/generated/model/workflowValue";
import { useState } from "react";
import {
	controlFor,
	type ValueControlKind,
} from "@/features/workflows/value-control";

const keyOf = (value: WorkflowValue | undefined) =>
	String(JSON.stringify(value));

/**
 * The control a field edits with, chosen when it mounts and again when the value
 * changes from outside it, so a value typed into the field never swaps the control
 * under the caret. `wrote` tells the hook of a value the field itself wrote.
 */
export function useControlKind(
	type: WorkflowStepValueType,
	value: WorkflowValue | undefined,
): [ValueControlKind, wrote: (value: WorkflowValue | undefined) => void] {
	const [kind, setKind] = useState(() => controlFor(type, value));
	const [expected, setExpected] = useState(() => keyOf(value));
	if (keyOf(value) !== expected) {
		setExpected(keyOf(value));
		setKind(controlFor(type, value));
	}
	return [kind, (next) => setExpected(keyOf(next))];
}
