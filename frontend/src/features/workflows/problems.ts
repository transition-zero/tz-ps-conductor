import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowNode } from "@tz-ps-conductor/sdk/generated/model/workflowNode";
import {
	findNode,
	listBlocks,
	SAVE_STEP,
	SAVE_TARGETS,
} from "@/features/workflows/form";

export interface WorkflowProblem {
	message: string;
	stepId?: string;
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

/**
 * The innermost node with an id on a refusal's `location`, and the keyword of that node
 * the path goes through. A location outside `body.workflow` names no node.
 * @example readLocated("body.workflow.steps.1.body.2.keywords.p_nom", form) // { stepId: "raise", parameter: "p_nom" }
 */
function readLocated(
	location: string,
	form: WorkflowForm,
): { stepId?: string; parameter?: string } {
	if (!location.startsWith(IN_WORKFLOW)) return {};
	const [first, ...path] = location.slice(IN_WORKFLOW.length).split(".");
	let nodes: readonly WorkflowNode[] | undefined =
		first === "steps" ? form.steps : undefined;
	let found: { stepId?: string; parameter?: string } = {};
	for (let at = 0; nodes !== undefined && at < path.length; at += 2) {
		const index = path[at] ?? "";
		const node = /^\d+$/.test(index) ? nodes[Number(index)] : undefined;
		if (node === undefined) break;
		if ("id" in node && typeof node.id === "string")
			found = {
				stepId: node.id,
				...(path[at + 1] === "keywords" &&
					path[at + 2] !== undefined && { parameter: path[at + 2] }),
			};
		nodes = listBlocks(node).find(([branch]) => branch === path[at + 1])?.[1];
	}
	return found;
}

const MISSING_ARGUMENT = /missing a required argument: '([^']+)'/;

/**
 * Where a refusal belongs: on the step it names, else the one its `location` points
 * into, and on the parameter it names, else the keyword of that step its `location`
 * points into, else the one a missing-argument message quotes.
 * A step the form no longer holds leaves it unplaced.
 */
export function placeProblem(
	error: PlaceableError,
	form: WorkflowForm,
	source: "check" | "save",
): WorkflowProblem {
	const located = readLocated(error.location, form);
	const stepId = error.step_id ?? located.stepId;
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

function listSteps(nodes: readonly WorkflowNode[]): WorkflowNode[] {
	return nodes.flatMap((node) => [
		node,
		...listBlocks(node).flatMap(([, inner]) => listSteps(inner)),
	]);
}

/**
 * The Save steps that name no network to save to, or both: the server finds these only
 * when the workflow runs.
 */
export function findSaveTargetProblems(
	form: WorkflowForm,
): { stepId: string; parameter: string; kind: "none" | "both" }[] {
	return listSteps(form.steps).flatMap((node) => {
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
