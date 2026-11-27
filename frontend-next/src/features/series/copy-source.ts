import { plural, t } from "@lingui/core/macro";
import type { NetworkSeriesIndexSeries } from "@tz-ps-conductor/sdk/generated/model";
import type { SeriesAddress } from "@/features/drafts/series-draft";
import { isSameTimestep } from "@/features/networks/time-axis/timesteps";
import { i18n } from "@/i18n";

/** How `other` differs from `axis`, or undefined where a positional copy holds. */
export function axisDifference(
	axis: readonly string[],
	other: readonly string[],
): string | undefined {
	if (other.length === 0) return t(i18n)`No time axis`;
	if (other.length !== axis.length) {
		const total = i18n.number(axis.length);
		return plural(other.length, {
			one: `# timestep, not ${total}`,
			other: `# timesteps, not ${total}`,
		});
	}
	const at = other.findIndex(
		(label, index) => !isSameTimestep(label, axis[index] ?? ""),
	);
	if (at === -1) return undefined;
	const label = other[at];
	return at === 0
		? t(i18n)`Same length, labels start ${label}`
		: t(i18n)`Same length, label ${i18n.number(at + 1)} is ${label}`;
}

/** Url token, then component, then the attributes it holds as series. */
export type CopySources = Map<string, Map<string, string[]>>;

/**
 * The series that can be copied into `target`, from the index of a network. Only
 * `target`'s attribute is listed unless `any`; each component lists it first.
 */
export function copySources(
	series: NetworkSeriesIndexSeries,
	target: SeriesAddress | undefined,
	attribute: string,
	any: boolean,
): CopySources {
	const sources: CopySources = new Map();
	for (const [type, attributes] of Object.entries(series)) {
		for (const [held, components] of Object.entries(attributes)) {
			if (!any && held !== attribute) continue;
			for (const component of Object.keys(components)) {
				if (
					target?.type === type &&
					target.attribute === held &&
					target.component === component
				)
					continue;
				const byComponent = sources.get(type) ?? new Map<string, string[]>();
				sources.set(type, byComponent);
				const before = byComponent.get(component) ?? [];
				byComponent.set(
					component,
					held === attribute ? [held, ...before] : [...before, held],
				);
			}
		}
	}
	return sources;
}

/** `chosen` while it is still on offer, else the first option. */
export function pick(
	options: readonly string[],
	chosen: string,
): string | undefined {
	return options.includes(chosen) ? chosen : options[0];
}
