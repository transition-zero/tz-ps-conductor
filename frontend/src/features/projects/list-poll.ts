import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isClientError } from "@/lib/errors";

type CapabilitiesRead = { data: Capabilities | undefined; isError: boolean };

/**
 * Whether an MCP client can change networks. A pending or failed read of the
 * capabilities counts as not served, even when an earlier read succeeded.
 */
export function isMcpServed(capabilities: CapabilitiesRead) {
	return (
		!capabilities.isError && capabilities.data?.mcp_server.is_available === true
	);
}

// Polls only while an MCP client is served, and a 4xx answer stops the poll, because
// the next poll gets the same answer.
export function pollListsWhileMcpServed(capabilities: CapabilitiesRead) {
	return ({ state }: { state: { error: unknown } }) =>
		isMcpServed(capabilities) && !isClientError(state.error)
			? RUN_POLL_MS
			: false;
}
