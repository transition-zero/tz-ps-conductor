import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model";

// A pending or failed read counts as keeping history, as a git-backed server does.
export function keepsNetworkHistory(capabilities: Capabilities | undefined) {
	return capabilities?.network_history.is_available !== false;
}
