import { useQuery } from "@tanstack/react-query";
import { useMatch } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import { isApiNotFound } from "@/lib/errors";

export type WorkflowView =
	| { kind: "editing" }
	| {
			kind: "version";
			versionId: string;
			stored: StoredWorkflow | undefined;
			isNotFound: boolean;
			isError: boolean;
			retry: () => void;
	  };

/**
 * What the editor shows: the workflow being edited, or an earlier version named by the
 * route's `version`, read only. A `version` on a draft, or naming the current version,
 * is read as editing, as is any place outside the editor's route.
 */
export function useWorkflowView(): WorkflowView {
	const match = useMatch({
		from: "/_shell/projects/$project/workflows/$workflow",
		shouldThrow: false,
	});
	const project = match?.params.project ?? "";
	const workflow = match?.params.workflow ?? "";
	const version = match?.search.version;
	const opensStored = match?.context.opens === "stored";
	const head = useQuery({
		...storedWorkflowQueryOptions(project, workflow),
		staleTime: "static",
		enabled: opensStored && version !== undefined,
	});
	const current = head.data?.version.version_id;
	// Until the current version is known, an earlier one asked for cannot be told from it.
	const isVersion =
		opensStored &&
		version !== undefined &&
		(current === undefined ? head.isPending : version !== current);
	const viewed = useQuery({
		...getGetWorkflowQueryOptions(project, workflow, { version }),
		staleTime: "static",
		enabled: isVersion && current !== undefined,
	});
	if (!isVersion) return { kind: "editing" };
	return {
		kind: "version",
		versionId: version,
		stored: viewed.data,
		// The server refuses a version id it could never hold as unprocessable.
		isNotFound:
			isApiNotFound(viewed.error) ||
			(viewed.error instanceof ApiError && viewed.error.status === 422),
		isError: viewed.isError,
		retry: () => void viewed.refetch(),
	};
}
