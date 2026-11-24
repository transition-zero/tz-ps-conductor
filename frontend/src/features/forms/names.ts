// The API enforces these on every addressable name but does not publish them in
// the contract, so they are restated here for feedback as the name is typed.
// The rules apply to the trimmed name, which is what the dialogs send.
export function nameProblem(name: string): string | undefined {
	const trimmed = name.trim();
	if (trimmed.length === 0) {
		return "Enter a name";
	}
	if (/[/?#]/.test(trimmed)) {
		return "A name cannot contain /, ? or #";
	}
	if (
		[...trimmed].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
	) {
		return "A name cannot contain control characters";
	}
	if (trimmed === "." || trimmed === "..") {
		return "A name cannot be . or ..";
	}
	return undefined;
}

// The server still refuses this name for a project it creates.
const RESERVED_PROJECT_NAME = "_unassigned";

export function projectNameProblem(name: string): string | undefined {
	return (
		nameProblem(name) ??
		(name.trim() === RESERVED_PROJECT_NAME
			? "This name is reserved"
			: undefined)
	);
}

export function isUntrimmed(text: string): boolean {
	return text.trim() !== text && text.trim() !== "";
}

export function nextNewName(base: string, names: readonly string[]): string {
	const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(`^${escaped}(?: (\\d+))?$`, "i");
	const numbers = names.flatMap((name) => {
		const match = pattern.exec(name.trim());
		return match ? [Number(match[1] ?? 1)] : [];
	});
	return `${base} ${Math.max(0, ...numbers) + 1}`;
}

// Names are compared without case, which is stricter than the API, so a name
// held in another spelling is not created alongside it.
export function nameInUse(
	name: string,
	names: readonly string[],
): string | undefined {
	const wanted = name.trim().toLowerCase();
	return names.find((held) => held.toLowerCase() === wanted);
}

export function nameRefusal(
	name: string,
	names: readonly string[],
	noun: string,
	check: (name: string) => string | undefined = nameProblem,
): string | undefined {
	const problem = check(name);
	if (problem !== undefined) {
		return problem;
	}
	const held = nameInUse(name, names);
	return held === undefined
		? undefined
		: `A ${noun} named ${held} already exists.`;
}
