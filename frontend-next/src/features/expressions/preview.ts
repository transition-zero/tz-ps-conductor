import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import {
	getPreviewNetworkExpressionMutationKey,
	previewNetworkExpression,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import type { ExpressionPreviewSource } from "@/features/expressions/expression-reference";

const PREVIEW_LIMIT = 5;

/**
 * Previews a reference against the network's current version, which
 * `network.version_id` names so a new version asks again. An earlier version is read-only
 * and takes no preview.
 */
export function networkPreview(
	network: Pick<Network, "project" | "name" | "version_id">,
	mode: ExpressionMode,
): ExpressionPreviewSource {
	const { project, name, version_id } = network;
	return {
		queryKey: [
			...getPreviewNetworkExpressionMutationKey(),
			project,
			name,
			version_id,
			mode,
		],
		read: (reference, signal) =>
			previewNetworkExpression(
				project,
				name,
				{ mode, reference, limit: PREVIEW_LIMIT },
				{ signal },
			),
	};
}
