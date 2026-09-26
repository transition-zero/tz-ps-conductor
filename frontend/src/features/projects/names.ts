import { isReservedProject } from "./reserved-project";

/**
 * Returns the first name validation message, or undefined when valid, without
 * trimming the input. Rejects empty names, surrounding whitespace, /, ?, #,
 * ASCII control characters, and the exact names "." and "..".
 * These API rules are not published in the contract.
 */
export function nameProblem(name: string): string | undefined {
	if (name.length === 0) {
		return "Enter a name";
	}
	if (name.trim() !== name) {
		return "Remove the spaces at the start or end";
	}
	if (/[/?#]/.test(name)) {
		return "A name cannot contain /, ? or #";
	}
	if (
		[...name].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
	) {
		return "A name cannot contain control characters";
	}
	if (name === "." || name === "..") {
		return "A name cannot be . or ..";
	}
	return undefined;
}

/** Returns the name validation message, also rejecting the exact name "_unassigned". */
export function projectNameProblem(name: string): string | undefined {
	return (
		nameProblem(name) ??
		(isReservedProject(name) ? "This name is reserved" : undefined)
	);
}

const NEW_PROJECT = /^new project(?: (\d+))?$/i;

/**
 * Suggests "New project N" using one more than the highest matching number in
 * the supplied names, starting at 1. Matching is case-insensitive, and a bare
 * "New project" counts as 1. This does not check availability on the server.
 */
export function nextNewProjectName(names: readonly string[]): string {
	const numbers = names.flatMap((name) => {
		const match = NEW_PROJECT.exec(name);
		return match ? [Number(match[1] ?? 1)] : [];
	});
	return `New project ${Math.max(0, ...numbers) + 1}`;
}
