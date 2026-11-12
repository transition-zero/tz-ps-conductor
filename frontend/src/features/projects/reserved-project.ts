import type { NetworkPage } from "@tz-ps-composer/sdk/generated/model/networkPage";
import { getListNetworksQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";

// The API sends no flag for the reserved project; its name on the wire is the only mark.
export const RESERVED_PROJECT = "_unassigned";

const RESERVED_PROJECT_LABEL = "<No Project>";

export const RESERVED_PROJECT_DESCRIPTION = "Networks not in a project";

export function isReservedProject(name: string): boolean {
	return name === RESERVED_PROJECT;
}

export function projectLabel(name: string): string {
	return isReservedProject(name) ? RESERVED_PROJECT_LABEL : name;
}

export function reservedNetworksQueryOptions() {
	return getListNetworksQueryOptions(RESERVED_PROJECT);
}

/** The reserved project first, then the others. Most people never use it, so it is
 * listed only once its listing holds a network, or while it is the current project. */
export function shownProjectNames(
	listed: readonly string[],
	reservedNetworks: NetworkPage | undefined,
	current?: string,
): string[] {
	const others = listed.filter((name) => !isReservedProject(name));
	const shown =
		(current !== undefined && isReservedProject(current)) ||
		(reservedNetworks?.items.length ?? 0) > 0;
	return shown ? [RESERVED_PROJECT, ...others] : others;
}
