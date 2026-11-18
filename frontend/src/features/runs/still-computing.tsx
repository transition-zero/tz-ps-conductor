import type { UnavailableMeasure } from "@tz-ps-conductor/sdk/generated/model/unavailableMeasure";

function listed(names: readonly string[]): string {
	if (names.length < 2) {
		return names.join("");
	}
	return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function isComputing(
	result: { measures_computing: readonly string[] } | undefined,
): boolean {
	return (result?.measures_computing.length ?? 0) > 0;
}

export function StillComputing({ measures }: { measures: readonly string[] }) {
	if (measures.length === 0) {
		return null;
	}
	return (
		<p className="text-muted-foreground text-sm">
			{listed(measures)} {measures.length === 1 ? "is" : "are"} still being
			computed.
		</p>
	);
}

/** One line per failure, naming every measure that shares it. */
export function Unavailable({
	measures,
}: {
	measures: readonly UnavailableMeasure[];
}) {
	const byDetail = new Map<string, string[]>();
	for (const measure of measures) {
		byDetail.set(measure.detail, [
			...(byDetail.get(measure.detail) ?? []),
			measure.name,
		]);
	}
	return [...byDetail].map(([detail, names]) => (
		<p key={detail} className="text-muted-foreground text-sm">
			{listed(names)} {names.length === 1 ? "is" : "are"} unavailable. {detail}
		</p>
	));
}
