import { t } from "@lingui/core/macro";

// The API enforces these on every addressable name but does not publish them in
// the contract, so they are restated here for feedback as the name is typed.
// The rules apply to the trimmed name, which is what the dialogs send.
export function nameProblem(name: string): string | undefined {
	const trimmed = name.trim();
	if (trimmed.length === 0) return t`Enter a name`;
	if (/[/?#]/.test(trimmed)) return t`A name cannot contain /, ? or #`;
	if (
		[...trimmed].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
	)
		return t`A name cannot contain control characters`;
	if (trimmed === "." || trimmed === "..") return t`A name cannot be . or ..`;
	return undefined;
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

/** `taken` is the message for a name another already holds. A blank name has none. */
export function nameRefusal(
	name: string,
	names: readonly string[],
	taken: string,
	check: (name: string) => string | undefined = nameProblem,
): string | undefined {
	if (name.trim() === "") return undefined;
	return (
		check(name) ?? (nameInUse(name, names) === undefined ? undefined : taken)
	);
}

/** As `nextNewName`, but compared exactly, as the API compares component names. */
export function nextFreeName(base: string, names: Iterable<string>): string {
	let highest = 0;
	for (const name of names) {
		if (name === base) {
			highest = Math.max(highest, 1);
		} else if (name.startsWith(`${base} `)) {
			const rest = name.slice(base.length + 1);
			if (/^\d+$/.test(rest)) {
				highest = Math.max(highest, Number(rest));
			}
		}
	}
	return `${base} ${highest + 1}`;
}
