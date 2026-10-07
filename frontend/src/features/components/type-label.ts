// `Generator` -> `generator`, `StorageUnit` -> `storage unit`.
export function singular(componentType: string): string {
	return componentType.replace(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase();
}
