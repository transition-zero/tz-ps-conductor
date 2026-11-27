import type { QueryClient } from "@tanstack/react-query";
import {
	getCapabilities,
	getGetCapabilitiesQueryKey,
	getGetCapabilitiesQueryOptions,
	getGetCapabilitiesSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model/capabilities";
import type { NetworkFileFormat } from "@tz-ps-conductor/sdk/generated/model/networkFileFormat";
import { fetchFresh } from "#/lib/fetch-fresh";

export function capabilitiesQueryOptions() {
	return getGetCapabilitiesSuspenseQueryOptions();
}

// Read again on every navigation, so an open tab sees a restart onto other storage.
// The route answers an ETag with no-cache, so the browser revalidates and a repeat
// read is a 304.
export function loadCapabilities(queryClient: QueryClient) {
	return fetchFresh(queryClient, getGetCapabilitiesQueryKey(), () =>
		getCapabilities(),
	);
}

// A read still pending, or one that failed, counts as keeping history: that shows what
// a git-backed server shows.
export function keepsHistory(capabilities: Capabilities | undefined): boolean {
	return capabilities?.network_history.is_available !== false;
}

// A read still pending, or one that failed, counts as not served, even when an earlier
// read succeeded, so nothing polls for it.
export function isMcpServed(capabilities: {
	data: Capabilities | undefined;
	isError: boolean;
}): boolean {
	return (
		!capabilities.isError && capabilities.data?.mcp_server.is_available === true
	);
}

export function networkFileFormatsQueryOptions() {
	return getGetCapabilitiesQueryOptions({
		query: { select: networkFileFormats },
	});
}

export async function readNetworkFileFormats(
	queryClient: QueryClient,
): Promise<NetworkFileFormat[]> {
	return networkFileFormats(await loadCapabilities(queryClient));
}

// Every installed format, including one the server cannot import, so a page can say why it
// refuses a file rather than only that it does.
function networkFileFormats(capabilities: Capabilities): NetworkFileFormat[] {
	return capabilities.network_files.formats;
}

export function importableOf(
	formats: readonly NetworkFileFormat[],
): NetworkFileFormat[] {
	return formats.filter((format) => format.can_import);
}

export function exportableFormatsQueryOptions(framework: string) {
	return getGetCapabilitiesQueryOptions({
		query: {
			select: (capabilities) =>
				capabilities.network_files.formats.filter(
					(format) =>
						format.can_export &&
						format.framework.toLowerCase() === framework.toLowerCase(),
				),
		},
	});
}
