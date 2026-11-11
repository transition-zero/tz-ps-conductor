import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type {
	RunCreateSolveParams,
	SolveOption,
	SolveOptionCondition,
} from "@tz-ps-composer/sdk/generated/model";
import { problemOf } from "@/lib/errors";

export interface RawRow {
	key: string;
	value: string;
}

export type ChoiceValue = string | boolean | RawRow[];

// Holds only the options the person has touched; the rest show their default.
export type SolveChoice = Record<string, ChoiceValue | undefined>;

export type Control = "switch" | "select" | "text" | "number" | "rows";

// The select item for an option left to the solver. No allowed value is empty.
export const UNCHOSEN = "";

export function controlOf(option: SolveOption): Control {
	switch (option.value_type) {
		case "boolean":
			return option.default == null ? "select" : "switch";
		case "string":
			return option.allowed_values == null ? "text" : "select";
		case "integer":
		case "number":
			return "number";
		case "mapping":
			return "rows";
	}
}

export const SOLVER = "solver";
export const ALGORITHM = "algorithm";

export interface OptionGroup {
	// The solver every option in the group applies to; undefined for those that apply to any.
	solver: string | undefined;
	options: SolveOption[];
}

function solverOf(option: SolveOption): string | undefined {
	const value = option.applies_when?.find(
		(condition) => condition.option === SOLVER,
	)?.values[0];
	return value === undefined ? undefined : String(value);
}

const CONTROL_RANK: Record<Control, number> = {
	number: 0,
	select: 0,
	text: 0,
	switch: 1,
	rows: 2,
};

/** The design's layout: the solver and its algorithm on top, then a group for each solver an option applies to, then one for the rest, each with its boxes before its switches. */
export function layOutOptions(options: readonly SolveOption[]): {
	top: SolveOption[];
	groups: OptionGroup[];
} {
	const top = [SOLVER, ALGORITHM].flatMap(
		(name) => options.find((option) => option.name === name) ?? [],
	);
	const groups: OptionGroup[] = [];
	for (const option of options) {
		if (top.includes(option)) continue;
		const solver = solverOf(option);
		let group = groups.find((each) => each.solver === solver);
		if (group === undefined) {
			group = { solver, options: [] };
			groups.push(group);
		}
		group.options.push(option);
	}
	for (const group of groups) {
		group.options.sort(
			(a, b) => CONTROL_RANK[controlOf(a)] - CONTROL_RANK[controlOf(b)],
		);
	}
	return {
		top,
		groups: [
			...groups.filter((group) => group.solver !== undefined),
			...groups.filter((group) => group.solver === undefined),
		],
	};
}

export function shownValue(
	option: SolveOption,
	choice: SolveChoice,
): ChoiceValue {
	const chosen = choice[option.name];
	if (chosen !== undefined) {
		return chosen;
	}
	switch (controlOf(option)) {
		case "switch":
			return option.default === true;
		case "rows":
			return [];
		default:
			return option.default == null ? UNCHOSEN : String(option.default);
	}
}

function rawValue(text: string): string | number | boolean {
	const trimmed = text.trim();
	if (trimmed === "true" || trimmed === "false") {
		return trimmed === "true";
	}
	const number = Number(trimmed);
	return trimmed !== "" && Number.isFinite(number) ? number : text;
}

// Undefined is an option left unchosen.
function parse(option: SolveOption, value: ChoiceValue): unknown {
	if (typeof value === "boolean") {
		return value;
	}
	if (Array.isArray(value)) {
		const rows = value.filter((row) => row.key.trim() !== "");
		return rows.length === 0
			? undefined
			: Object.fromEntries(
					rows.map((row) => [row.key.trim(), rawValue(row.value)]),
				);
	}
	const text = value.trim();
	if (text === UNCHOSEN) {
		return undefined;
	}
	switch (option.value_type) {
		case "boolean":
			return text === "true";
		case "integer":
		case "number":
			return Number(text);
		default:
			return value;
	}
}

function currentValue(option: SolveOption, choice: SolveChoice): unknown {
	const chosen = choice[option.name];
	return (
		(chosen === undefined ? undefined : parse(option, chosen)) ?? option.default
	);
}

export function blockingCondition(
	option: SolveOption,
	options: readonly SolveOption[],
	choice: SolveChoice,
): SolveOptionCondition | undefined {
	return option.applies_when?.find((condition) => {
		const other = options.find((each) => each.name === condition.option);
		const current =
			other === undefined ? undefined : currentValue(other, choice);
		return !condition.values.some((value) => value === current);
	});
}

export function problemOfChoice(
	option: SolveOption,
	value: ChoiceValue,
): MessageDescriptor | undefined {
	if (Array.isArray(value)) {
		return value.some((row) => row.key.trim() === "" && row.value.trim() !== "")
			? msg`Name each option.`
			: undefined;
	}
	if (typeof value === "boolean" || controlOf(option) !== "number") {
		return undefined;
	}
	const text = value.trim();
	if (text === "") {
		return undefined;
	}
	const number = Number(text);
	if (!Number.isFinite(number)) {
		return msg`Enter a number.`;
	}
	if (option.value_type === "integer" && !Number.isInteger(number)) {
		return msg`Enter a whole number.`;
	}
	if (option.minimum != null && number < option.minimum) {
		const minimum = option.minimum;
		return msg`At least ${minimum}.`;
	}
	return undefined;
}

export function choiceProblems(
	options: readonly SolveOption[],
	choice: SolveChoice,
): Record<string, MessageDescriptor> {
	const problems: Record<string, MessageDescriptor> = {};
	for (const option of options) {
		const chosen = choice[option.name];
		const problem =
			chosen === undefined ||
			blockingCondition(option, options, choice) !== undefined
				? undefined
				: problemOfChoice(option, chosen);
		if (problem !== undefined) {
			problems[option.name] = problem;
		}
	}
	return problems;
}

/** Only the options changed from their default and open to choice; undefined when none. */
export function solveParams(
	options: readonly SolveOption[],
	choice: SolveChoice,
): RunCreateSolveParams | undefined {
	const params: RunCreateSolveParams = {};
	for (const option of options) {
		const chosen = choice[option.name];
		if (
			chosen === undefined ||
			blockingCondition(option, options, choice) !== undefined
		) {
			continue;
		}
		const value = parse(option, chosen);
		if (value !== undefined && value !== option.default) {
			params[option.name] = value;
		}
	}
	return Object.keys(params).length === 0 ? undefined : params;
}

/** The choice a run's params make, so the form opens on what the last run chose. */
export function choiceFromParams(
	options: readonly SolveOption[],
	params: Record<string, unknown>,
): SolveChoice {
	const choice: SolveChoice = {};
	for (const option of options) {
		const value = params[option.name];
		if (value === undefined || value === null) continue;
		if (typeof value === "object") {
			choice[option.name] = Object.entries(value).map(([key, each]) => ({
				key,
				value: String(each),
			}));
		} else if (controlOf(option) === "switch") {
			choice[option.name] = value === true;
		} else {
			choice[option.name] = String(value);
		}
	}
	return choice;
}

export function solveRefusal(
	error: unknown,
	options: readonly SolveOption[],
): { fields: Record<string, string>; form?: string } | undefined {
	const problem = problemOf(error);
	if (problem?.type !== "/problems/invalid-solve-params") {
		return undefined;
	}
	const mapping: { fields: Record<string, string>; form?: string } = {
		fields: {},
	};
	for (const { location, message } of problem.errors ?? []) {
		const name = location.replace(/^body\.solve_params\./, "").split(".")[0];
		if (name !== undefined && options.some((option) => option.name === name)) {
			mapping.fields[name] ??= message;
		} else {
			mapping.form ??= message;
		}
	}
	if (Object.keys(mapping.fields).length === 0) {
		mapping.form ??= problem.detail;
	}
	return mapping;
}
