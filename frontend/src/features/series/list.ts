import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";

const comma = (before: string, after: string) =>
	t(i18n)({ message: `${before}, ${after}`, context: "list separator" });

export function andList(items: readonly string[]): string {
	const last = items.at(-1) ?? "";
	if (items.length < 2) {
		return last;
	}
	const rest = items.slice(0, -1).reduce(comma);
	return t(i18n)({ message: `${rest} and ${last}`, context: "list ending" });
}
