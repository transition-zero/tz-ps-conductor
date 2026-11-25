import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model";
import { RUN_POLL_MS } from "@/features/runs/constants";
import { isClientError } from "@/lib/errors";

// Polls only while an MCP client can create networks. A pending or failed read of the
// capabilities counts as not served, and a 4xx answer stops the poll, because the next
// poll gets the same answer.
export function pollListsWhileMcpServed(
	capabilities: Capabilities | undefined,
) {
	return ({ state }: { state: { error: unknown } }) =>
		capabilities?.mcp_server.is_available === true &&
		!isClientError(state.error)
			? RUN_POLL_MS
			: false;
}
