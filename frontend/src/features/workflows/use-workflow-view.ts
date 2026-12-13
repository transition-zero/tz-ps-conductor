import { useQuery } from "@tanstack/react-query";
import { useMatch } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import type { WorkflowRunGraph } from "@tz-ps-conductor/sdk/generated/model/workflowRunGraph";
import { getGetWorkflowRunGraphQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { workflowRunQueryOptions } from "@/features/workflows/use-workflow-runs";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";
import { isRunOfWorkflow } from "@/features/workflows/workflow-renames";
import { isApiNotFound, problemOf } from "@/lib/errors";

const UNREADABLE = "/problems/workflow-run-unreadable";

export type WorkflowView =
	| { kind: "editing" }
	| {
			kind: "version";
			versionId: string;
			stored: StoredWorkflow | undefined;
			isNotFound: boolean;
			isError: boolean;
			retry: () => void;
	  }
	| {
			kind: "run";
			runId: string;
			run: WorkflowRun | undefined;
			graph: WorkflowRunGraph | undefined;
			// The server's reason the run's graph cannot be read.
			unreadable: string | undefined;
			isNotFound: boolean;
			isError: boolean;
			retry: () => void;
	  };

/**
 * What the editor shows: the workflow being edited, an earlier version named by the
 * route's `version`, or a run named by its `run`, each but the first read only. A `run`
 * wins over a `version`. Either on a draft, and a `version` naming the current version,
 * is read as editing, as is any place outside the editor's route. A run of another
 * workflow is not found, and its graph is never read.
 */
export function useWorkflowView(): WorkflowView {
	const match = useMatch({
		from: "/_shell/projects/$project/workflows/$workflow",
		shouldThrow: false,
	});
	const project = match?.params.project ?? "";
	const workflow = match?.params.workflow ?? "";
	const runId = match?.search.run;
	const opensStored = match?.context.opens === "stored";
	const isRun = opensStored && runId !== undefined;
	const version = isRun ? undefined : match?.search.version;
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
	const run = useQuery({
		...workflowRunQueryOptions(runId ?? ""),
		enabled: isRun,
	});
	const isForeign =
		run.data !== undefined && !isRunOfWorkflow(run.data, project, workflow);
	const isOwn = run.data !== undefined && !isForeign;
	const graph = useQuery({
		...getGetWorkflowRunGraphQueryOptions(runId ?? ""),
		staleTime: "static",
		enabled: isRun && isOwn,
	});
	if (isRun) {
		const graphProblem = problemOf(graph.error);
		const unreadable =
			graphProblem?.type === UNREADABLE
				? (graphProblem.detail ?? "")
				: undefined;
		const isNotFound =
			isForeign || isApiNotFound(run.error) || isApiNotFound(graph.error);
		return {
			kind: "run",
			runId,
			run: isNotFound ? undefined : run.data,
			graph: isNotFound ? undefined : graph.data,
			unreadable: isNotFound ? undefined : unreadable,
			isNotFound,
			isError: run.isError || (graph.isError && unreadable === undefined),
			retry: () => {
				void run.refetch();
				if (isOwn) void graph.refetch();
			},
		};
	}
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
