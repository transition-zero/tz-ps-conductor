import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";

export function versionLabel(version: NetworkVersion): string {
	return `v${version.version_number} ${version.title}`;
}

export function findVersion(
	versions: readonly NetworkVersion[] | undefined,
	id: string | null | undefined,
): NetworkVersion | undefined {
	return versions?.find((version) => version.version_id === id);
}
