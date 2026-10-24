import type { NetworkPage } from "#/sdk/generated/model/networkPage";
import { getListNetworksQueryOptions } from "#/sdk/generated/networks/networks";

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

/** The reserved project first, then the others. It is left out only once its listing
 * shows it empty, so a slow or failed listing never hides a network. */
export function shownProjectNames(
	listed: readonly string[],
	reservedNetworks: NetworkPage | undefined,
): string[] {
	const others = listed.filter((name) => !isReservedProject(name));
	return reservedNetworks?.items.length === 0
		? others
		: [RESERVED_PROJECT, ...others];
}
