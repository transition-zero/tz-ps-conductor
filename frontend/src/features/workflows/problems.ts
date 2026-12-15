import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import {
	findNode,
	listBlocks,
	listNodes,
	SAVE_STEP,
	SAVE_TARGETS,
} from "@/features/workflows/form";

export interface WorkflowProblem {
	message: string;
	stepId?: string;
	// Set only for a refusal of the function itself, not of a node inside it.
	functionName?: string;
	// Set only with `functionName`: the field of the function its location names, such
	// as `name`, `parameters` or `result`.
	field?: string;
	parameter?: string;
	// Code points into the parameter's expression.
	position?: number;
	end?: number;
	source: "check" | "save" | "client";
}

/** A check's refusal, or one of a save's 422 errors. */
export interface PlaceableError {
	location: string;
	message: string;
	step_id?: string | null;
	parameter?: string | null;
	position?: number;
	end?: number;
}

const IN_WORKFLOW = "body.workflow.";

const readIndex = (part: string | undefined) =>
	part !== undefined && /^\d+$/.test(part) ? Number(part) : undefined;

interface Located {
	stepId?: string;
	functionName?: string;
	field?: string;
	parameter?: string;
}

// The keyword, argument or, for a call's `input`, the first parameter that `field` names.
function readParameter(
	node: WorkflowNode,
	field: string | undefined,
	name: string | undefined,
	form: WorkflowForm,
): string | undefined {
	if (node.kind === "call") {
		if (field === "arguments") return name;
		if (field === "input")
			return form.functions?.find((held) => held.name === node.function)
				?.parameters[0]?.name;
		return undefined;
	}
	return field === "keywords" ? name : undefined;
}

/**
 * The innermost node with an id on a refusal's `location`, and the keyword of that node
 * the path goes through; else, for a location on a function but in none of its nodes,
 * that function, and the parameter it names. A location outside `body.workflow` names
 * neither. The indexes are those of the form the refusal answers.
 * @example readLocated("body.workflow.steps.1.body.2.keywords.p_nom", form) // { stepId: "raise", parameter: "p_nom" }
 */
function readLocated(location: string, form: WorkflowForm): Located {
	if (!location.startsWith(IN_WORKFLOW)) return {};
	let [first, ...path] = location.slice(IN_WORKFLOW.length).split(".");
	let nodes: readonly WorkflowNode[] | undefined =
		first === "steps" ? form.steps : undefined;
	let found: Located = {};
	if (first === "functions") {
		const held = form.functions?.[readIndex(path[0]) ?? -1];
		if (held === undefined) return {};
		if (path[1] !== "steps") {
			const parameter =
				path[1] === "parameters"
					? held.parameters[readIndex(path[2]) ?? -1]?.name
					: undefined;
			return {
				functionName: held.name,
				...(path[1] !== undefined && { field: path[1] }),
				...(parameter !== undefined && { parameter }),
			};
		}
		nodes = held.steps;
		path = path.slice(2);
		found = { functionName: held.name };
	}
	for (let at = 0; nodes !== undefined && at < path.length; at += 2) {
		const index = readIndex(path[at]);
		const node = index === undefined ? undefined : nodes[index];
		if (node === undefined) break;
		if ("id" in node && typeof node.id === "string") {
			const parameter = readParameter(node, path[at + 1], path[at + 2], form);
			found = {
				stepId: node.id,
				...(parameter !== undefined && { parameter }),
			};
		}
		nodes = listBlocks(node).find(([branch]) => branch === path[at + 1])?.[1];
	}
	return found;
}

const MISSING_ARGUMENT = /missing a required argument: '([^']+)'/;

/**
 * Where a refusal belongs: on the step it names, else the one its `location` points
 * into, and on the parameter it names, else the keyword of that step its `location`
 * points into, else the one a missing-argument message quotes. A refusal of a function
 * but of none of its nodes belongs on that function.
 * A step the form no longer holds leaves it unplaced.
 */
export function placeProblem(
	error: PlaceableError,
	form: WorkflowForm,
	source: "check" | "save",
): WorkflowProblem {
	const located = readLocated(error.location, form);
	const stepId = error.step_id ?? located.stepId;
	if (stepId === undefined && located.functionName !== undefined) {
		const parameter = error.parameter ?? located.parameter;
		return {
			message: error.message,
			functionName: located.functionName,
			...(located.field !== undefined && { field: located.field }),
			...(parameter !== undefined && { parameter }),
			source,
		};
	}
	if (stepId === undefined || findNode(form, stepId) === undefined)
		return { message: error.message, source };
	const parameter =
		error.parameter ??
		(stepId === located.stepId ? located.parameter : undefined) ??
		MISSING_ARGUMENT.exec(error.message)?.[1];
	return {
		message: error.message,
		stepId,
		...(parameter !== undefined && { parameter }),
		...(error.position !== undefined && { position: error.position }),
		...(error.end !== undefined && { end: error.end }),
		source,
	};
}

const AT_POSITION = /at position (\d+)/;

const WORD = /^[\p{L}\p{N}_]+/u;

const utf16Offset = (text: string, codePoints: number) =>
	Array.from(text).slice(0, codePoints).join("").length;

/**
 * The span of `text` a problem points at, in UTF-16 offsets: from its `position` to its
 * `end`, else from the "at position N" its message gives to the end of the word there,
 * or the one character there when no word starts at it.
 * @example problemSpan({ message: "… at position 4: …", source: "check" }, "sum(Generatr.p)") // { start: 4, end: 12 }
 */
export function problemSpan(
	problem: WorkflowProblem,
	text: string,
): { start: number; end: number } | undefined {
	if (problem.position !== undefined)
		return {
			start: utf16Offset(text, problem.position),
			end: utf16Offset(text, problem.end ?? problem.position + 1),
		};
	const found = AT_POSITION.exec(problem.message);
	if (found === null) return undefined;
	const start = utf16Offset(text, Number(found[1]));
	const rest = text.slice(start);
	const word = WORD.exec(rest)?.[0].length ?? 0;
	const length = word > 0 ? word : (Array.from(rest)[0]?.length ?? 0);
	return { start, end: start + length };
}

/**
 * The Save steps that name no network to save to, or both: the server finds these only
 * when the workflow runs.
 */
export function findSaveTargetProblems(
	form: WorkflowForm,
): { stepId: string; parameter: string; kind: "none" | "both" }[] {
	return listNodes(form).flatMap((node) => {
		if (node.kind !== "step" || node.step !== SAVE_STEP) return [];
		const keywords = node.keywords ?? {};
		const named = SAVE_TARGETS.filter(
			(target) => Object.hasOwn(keywords, target) && keywords[target] != null,
		);
		if (named.length === 1) return [];
		return [
			{
				stepId: node.id,
				parameter: SAVE_TARGETS[0] as string,
				kind: named.length === 0 ? ("none" as const) : ("both" as const),
			},
		];
	});
}

const sameProblem = (a: WorkflowProblem, b: WorkflowProblem) =>
	a.message === b.message &&
	a.stepId === b.stepId &&
	a.functionName === b.functionName &&
	a.field === b.field &&
	a.parameter === b.parameter &&
	a.position === b.position &&
	a.end === b.end;

/** Every problem, the check's first, with a save problem the check also found once. */
export function joinProblems(
	check: WorkflowProblem | undefined,
	save: readonly WorkflowProblem[],
	client: readonly WorkflowProblem[],
): WorkflowProblem[] {
	return [
		...(check === undefined ? [] : [check]),
		...save.filter(
			(problem) => check === undefined || !sameProblem(problem, check),
		),
		...client,
	];
}

export const problemsOf = (
	problems: readonly WorkflowProblem[],
	id: string,
): WorkflowProblem[] => problems.filter((problem) => problem.stepId === id);

/** Each problem with a key unique among them, as a refusal may repeat a problem word for word. */
export function keyedProblems(
	problems: readonly WorkflowProblem[],
): [string, WorkflowProblem][] {
	const seen = new Map<string, number>();
	return problems.map((problem) => {
		const text = JSON.stringify(problem);
		const count = (seen.get(text) ?? 0) + 1;
		seen.set(text, count);
		return [`${text}#${count}`, problem];
	});
}
