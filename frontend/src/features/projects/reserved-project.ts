// The API sends no flag for the reserved project; its name on the wire is the only mark.
export const RESERVED_PROJECT = "_unassigned";

export const RESERVED_PROJECT_LABEL = "<No Project>";

export function isReservedProject(name: string): boolean {
	return name === RESERVED_PROJECT;
}

export function projectLabel(name: string): string {
	return isReservedProject(name) ? RESERVED_PROJECT_LABEL : name;
}
