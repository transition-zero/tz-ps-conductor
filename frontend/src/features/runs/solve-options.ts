import type { RunCreateSolveParams } from "@tz-ps-conductor/sdk/generated/model/runCreateSolveParams";
import type { SolveOption } from "@tz-ps-conductor/sdk/generated/model/solveOption";
import {
	type ProblemMapping,
	problemSlug,
	readProblem,
} from "#/features/forms/problem";

export interface RawRow {
	key: string;
	value: string;
}

export type ChoiceValue = string | boolean | RawRow[];

// Holds only the options the person has touched; the rest show their default.
export type SolveChoice = Record<string, ChoiceValue | undefined>;

export type Control = "checkbox" | "select" | "text" | "number" | "rows";

// The select item for an option left to the solver. No allowed value is empty.
export const UNCHOSEN = "";

export function controlOf(option: SolveOption): Control {
	switch (option.value_type) {
		case "boolean":
			return option.default == null ? "select" : "checkbox";
		case "string":
			return option.allowed_values == null ? "text" : "select";
		case "integer":
		case "number":
			return "number";
		case "mapping":
			return "rows";
	}
}

export function selectItems(
	option: SolveOption,
): { value: string; label: string }[] {
	const items =
		option.value_type === "boolean"
			? [
					{ value: "true", label: "On" },
					{ value: "false", label: "Off" },
				]
			: (option.allowed_values ?? []).map((value) => ({ value, label: value }));
	return option.default == null
		? [{ value: UNCHOSEN, label: "Default" }, ...items]
		: items;
}

export function optionLabel(
	options: readonly SolveOption[],
	name: string,
): string {
	const option = options.find((each) => each.name === name);
	if (option?.label != null) {
		return option.label;
	}
	const words = name.replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

// A method with at most this many options shows them all; one with more keeps all but
// its string options under Advanced.
const SHOWN_WHOLE = 6;

export function isMainOption(
	option: SolveOption,
	options: readonly SolveOption[],
): boolean {
	return options.length <= SHOWN_WHOLE || option.value_type === "string";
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
		case "checkbox":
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

export function blockedBy(
	option: SolveOption,
	options: readonly SolveOption[],
	choice: SolveChoice,
): string | undefined {
	for (const condition of option.applies_when ?? []) {
		const other = options.find((each) => each.name === condition.option);
		const current =
			other === undefined ? undefined : currentValue(other, choice);
		if (!condition.values.some((value) => value === current)) {
			return `Applies only when the ${optionLabel(options, condition.option).toLowerCase()} is ${condition.values.join(" or ")}.`;
		}
	}
	return undefined;
}

export function problemOf(
	option: SolveOption,
	value: ChoiceValue,
): string | undefined {
	if (Array.isArray(value)) {
		return value.some((row) => row.key.trim() === "" && row.value.trim() !== "")
			? "Name each option."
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
		return "Enter a number.";
	}
	if (option.value_type === "integer" && !Number.isInteger(number)) {
		return "Enter a whole number.";
	}
	if (option.minimum != null && number < option.minimum) {
		return `At least ${option.minimum}.`;
	}
	return undefined;
}

export function choiceProblems(
	options: readonly SolveOption[],
	choice: SolveChoice,
): Record<string, string> {
	const problems: Record<string, string> = {};
	for (const option of options) {
		const chosen = choice[option.name];
		const problem =
			chosen === undefined || blockedBy(option, options, choice) !== undefined
				? undefined
				: problemOf(option, chosen);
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
			blockedBy(option, options, choice) !== undefined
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

/** A refusal of the solve params, mapped onto the options it names. */
export function solveRefusal(
	error: unknown,
	options: readonly SolveOption[],
): ProblemMapping<string> | undefined {
	const problem = readProblem(error);
	if (
		problem === undefined ||
		problemSlug(problem) !== "invalid-solve-params"
	) {
		return undefined;
	}
	const mapping: ProblemMapping<string> = { fields: {} };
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

export function formatSolveParam(value: unknown): string {
	if (typeof value === "object" && value !== null) {
		return Object.entries(value)
			.map(([key, each]) => `${key}=${String(each)}`)
			.join(", ");
	}
	return String(value);
}
