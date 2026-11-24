import { t } from "@lingui/core/macro";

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
	taken: string,
	check: (name: string) => string | undefined = nameProblem,
): string | undefined {
	if (name.trim() === "") return undefined;
	return (
		check(name) ?? (nameInUse(name, names) === undefined ? undefined : taken)
	);
}
