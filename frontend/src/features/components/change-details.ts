import type { DraftEntry } from "./draft/draft";
import { shownValue } from "./format-value";

export function changeDetails(entry: DraftEntry): string {
	switch (entry.op) {
		case "create":
			return `${Object.keys(entry.body).length} fields set`;
		case "delete":
			return "";
		case "update": {
			const fields = Object.entries(entry.patch)
				.filter(([field]) => field !== "name")
				.map(
					([field, value]) =>
						`${field} ${shownValue(entry.before[field])} → ${shownValue(value)}`,
				);
			const renamed =
				typeof entry.patch.name === "string"
					? [`renamed ${entry.name} → ${entry.patch.name} · references follow`]
					: [];
			return [...renamed, ...fields].join(" · ");
		}
	}
}
