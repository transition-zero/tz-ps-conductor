import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";

/**
 * The parameter a refusal is about: the one it names, or the one a missing-argument
 * refusal quotes, which the server leaves unnamed.
 * @example readRefusedParameter({ message: "step 'load': missing a required argument: 'version'", parameter: null, ... }) // "version"
 */
export function readRefusedParameter(
	refusal: WorkflowRefusal | undefined,
): string | undefined {
	if (refusal === undefined) return undefined;
	return (
		refusal.parameter ??
		/missing a required argument: '([^']+)'/.exec(refusal.message)?.[1]
	);
}

/**
 * Where in an expression a refusal points, in UTF-16 units: from the position the
 * server gives, to the end of the word there.
 * @example readRefusalSpan("… refused on PyPSA at position 4: …", "sum(Generatr.p)") // { start: 4, end: 12 }
 */
export function readRefusalSpan(
	message: string,
	text: string,
): { start: number; end: number } | undefined {
	const found = /at position (\d+)/.exec(message);
	if (found === null) return undefined;
	const start = Math.min(Number(found[1]), text.length);
	const word = /^[\p{L}\p{N}_]+/u.exec(text.slice(start))?.[0].length ?? 0;
	return { start, end: start + word };
}

/**
 * The id of the node a refusal's `location` points into, for a refusal that names no
 * step: the innermost node with an id on the path.
 * @example readLocatedStep("steps.1.then.0", form) // "outer"
 */
export function readLocatedStep(
	location: string,
	form: WorkflowForm,
): string | undefined {
	let held: unknown = form;
	let found: string | undefined;
	for (const part of location.split(".")) {
		if (held === null || typeof held !== "object") break;
		held = (held as Record<string, unknown>)[part];
		const id = (held as { id?: unknown } | null)?.id;
		if (typeof id === "string" && !Array.isArray(held)) found = id;
	}
	return found;
}
