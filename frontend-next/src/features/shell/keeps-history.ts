import type { Capabilities } from "@tz-ps-conductor/sdk/generated/model";

export function keepsNetworkHistory(capabilities: Capabilities | undefined) {
	return capabilities?.network_history.is_available !== false;
}
