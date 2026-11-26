import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";

export function andList(items: readonly string[]): string {
	const last = items.at(-1) ?? "";
	return items.length < 2
		? last
		: t(i18n)`${items.slice(0, -1).join(", ")} and ${last}`;
}
