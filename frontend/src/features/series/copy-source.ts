import type { NetworkSeriesIndexSeries } from "@tz-ps-conductor/sdk/generated/model/networkSeriesIndexSeries";
import { isSameTimestep } from "#/features/networks/timesteps";
import { formatCount, plural } from "#/lib/format-number";
import type { SeriesAddress } from "./series-read";

// A copy is positional, so only the same timesteps in the same order will do.
export function axisDifference(
	axis: readonly string[],
	other: readonly string[],
): string | undefined {
	if (other.length === 0) {
		return "No time axis";
	}
	if (other.length !== axis.length) {
		return `${plural(other.length, "timestep")}, not ${formatCount(axis.length)}`;
	}
	const at = other.findIndex(
		(label, index) => !isSameTimestep(label, axis[index] ?? ""),
	);
	if (at === -1) {
		return undefined;
	}
	return at === 0
		? `Same length, labels start ${other[0]}`
		: `Same length, label ${formatCount(at + 1)} is ${other[at]}`;
}

// url token -> component -> attributes held as series.
export type CopySources = Map<string, Map<string, string[]>>;

export function copySources(
	series: NetworkSeriesIndexSeries,
	exclude: Omit<SeriesAddress, "project" | "network"> | undefined,
	onlyAttribute?: string,
): CopySources {
	const sources: CopySources = new Map();
	for (const [type, attributes] of Object.entries(series)) {
		for (const [attribute, components] of Object.entries(attributes)) {
			if (onlyAttribute !== undefined && attribute !== onlyAttribute) {
				continue;
			}
			for (const component of Object.keys(components)) {
				if (
					exclude?.type === type &&
					exclude.attribute === attribute &&
					exclude.component === component
				) {
					continue;
				}
				const byComponent = sources.get(type) ?? new Map<string, string[]>();
				sources.set(type, byComponent);
				byComponent.set(component, [
					...(byComponent.get(component) ?? []),
					attribute,
				]);
			}
		}
	}
	return sources;
}

// A choice no longer on offer falls back to the first that is.
export function pick(
	options: readonly string[],
	chosen: string,
): string | undefined {
	return options.includes(chosen) ? chosen : options[0];
}
