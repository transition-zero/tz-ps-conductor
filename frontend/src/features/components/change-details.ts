import type { DraftEntry } from "./draft/draft";

const NUMBER = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 });

// A solver's -0, or a tiny negative rounded away, would otherwise read "-0".
export function formatNumber(value: number): string {
	const shown = NUMBER.format(value);
	return shown === "-0" ? "0" : shown;
}

export function shownValue(value: unknown): string {
	if (value === null || value === undefined) {
		return "default";
	}
	if (typeof value === "number") {
		return formatNumber(value);
	}
	return typeof value === "object" ? "curve" : String(value);
}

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

export const OP_BADGE = {
	create: "bg-success/15 text-success",
	update: "bg-warning/20 text-warning",
	delete: "bg-destructive/15 text-destructive",
} as const;
