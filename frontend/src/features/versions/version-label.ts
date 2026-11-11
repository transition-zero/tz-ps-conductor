import type { NetworkVersion } from "@tz-ps-composer/sdk/generated/model/networkVersion";

// Storage that keeps one version numbers it 1 and titles it nothing, whatever wrote it.
export function versionLabel(
	version: NetworkVersion,
	keepsHistory: boolean,
): string {
	return keepsHistory
		? `v${version.version_number} ${version.title}`
		: "Current version";
}

export function findVersion(
	versions: readonly NetworkVersion[] | undefined,
	id: string | null | undefined,
): NetworkVersion | undefined {
	return versions?.find((version) => version.version_id === id);
}
