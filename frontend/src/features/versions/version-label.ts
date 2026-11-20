import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";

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

const REQUEST_NOTE = /^request urn:uuid:[0-9a-f-]{36}$/;

// A version saved without a description keeps the request note, which names a log line.
export function versionDescription(
	version: NetworkVersion,
): string | undefined {
	const description = version.description?.trim();
	return description && !REQUEST_NOTE.test(description)
		? version.description
		: undefined;
}
