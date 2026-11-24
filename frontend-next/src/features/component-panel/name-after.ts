import { nextFreeName } from "@/features/components/utils";

/**
 * The name to put after `above`, counting on from its trailing number, padded to its
 * width, past the names in `taken`. A name with no trailing number, or none at all,
 * gives `nextFreeName` of it or of `base`.
 *
 * @example nameAfter("G09", new Set(["G10"]), "New generator") // "G11"
 */
export function nameAfter(
	above: string,
	taken: ReadonlySet<string>,
	base: string,
): string {
	const numbered = /^(.*?)(\d+)$/.exec(above);
	if (numbered === null)
		return nextFreeName(above === "" ? base : above, taken);
	const [, prefix = "", digits = ""] = numbered;
	// BigInt, as a Number past 2^53 rounds back onto a name already taken.
	for (let next = BigInt(digits) + 1n; ; next++) {
		const name = `${prefix}${String(next).padStart(digits.length, "0")}`;
		if (!taken.has(name)) return name;
	}
}
