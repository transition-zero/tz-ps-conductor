import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { AuthoringStep } from "@tz-ps-composer/sdk/generated/model/authoringStep";
import type { CopiedFrom } from "@tz-ps-composer/sdk/generated/model/copiedFrom";
import type { Network } from "@tz-ps-composer/sdk/generated/model/network";
import {
	getGetNetworkVersionQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	capabilitiesQueryOptions,
	keepsHistory,
} from "#/features/capabilities/capabilities";
import { projectLabel } from "#/features/projects/reserved-project";
import { shortId } from "#/lib/short-id";

// A copy's first version names its source, and so does one a workflow step saved; the
// listing is oldest first.
export function NetworkLineage({ network }: { network: Network }) {
	const versions = useQuery(
		getListNetworkVersionsQueryOptions(network.project, network.name),
	);
	const first = versions.data?.items[0];
	return (
		<>
			{first?.copied_from != null && (
				<CopiedFromLine source={first.copied_from} />
			)}
			{first?.authoring_step != null && (
				<SavedFromLine step={first.authoring_step} />
			)}
		</>
	);
}

function SavedFromLine({ step }: { step: AuthoringStep }) {
	return (
		<span className="text-muted-foreground text-sm">
			Saved from workflow run{" "}
			<Link
				to="/workflow-runs/$id"
				params={{ id: step.workflow_run_id }}
				className="text-foreground underline-offset-4 hover:underline"
			>
				{shortId(step.workflow_run_id)}
			</Link>
			, step {step.step_key}
		</span>
	);
}

function CopiedFromLine({ source }: { source: CopiedFrom }) {
	// The source may since have been renamed or deleted; its id stands in then.
	const version = useQuery(
		getGetNetworkVersionQueryOptions(
			source.project,
			source.network,
			source.version_id,
		),
	);
	const isHistoryKept = keepsHistory(useQuery(capabilitiesQueryOptions()).data);
	if (version.isPending) {
		return null;
	}
	const label = !version.isSuccess
		? shortId(source.version_id)
		: isHistoryKept
			? `v${version.data.version_number}`
			: "Current version";

	return (
		<span className="text-muted-foreground text-sm">
			Copied from{" "}
			<Link
				to="/projects/$project/networks/$name"
				params={{ project: source.project, name: source.network }}
				className="text-foreground underline-offset-4 hover:underline"
			>
				{projectLabel(source.project)} / {source.network} {label}
			</Link>
		</span>
	);
}
