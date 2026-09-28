import { isReservedProject } from "./reserved-project";

// The API enforces these on every addressable name but does not publish them in
// the contract, so they are restated here for feedback as the name is typed.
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

export function projectNameProblem(name: string): string | undefined {
	return (
		nameProblem(name) ??
		(isReservedProject(name) ? "This name is reserved" : undefined)
	);
}

const NEW_PROJECT = /^new project(?: (\d+))?$/i;

export function nextNewProjectName(names: readonly string[]): string {
	const numbers = names.flatMap((name) => {
		const match = NEW_PROJECT.exec(name);
		return match ? [Number(match[1] ?? 1)] : [];
	});
	return `New project ${Math.max(0, ...numbers) + 1}`;
}
