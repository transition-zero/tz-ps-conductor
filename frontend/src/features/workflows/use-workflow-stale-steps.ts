import { useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRun } from "@tz-ps-conductor/sdk/generated/model/workflowRun";
import { getGetWorkflowQueryOptions } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useMemo } from "react";
import { findStaleSteps } from "@/features/workflows/stale";
import { storedWorkflowQueryOptions } from "@/features/workflows/utils";

const NONE: ReadonlyMap<string, string> = new Map();

/**
 * The steps whose output in `run` the draft `form` has put out of date, compared with
 * the form of the version the run ran. None while that form is unread or unreadable.
 */
export function useWorkflowStaleSteps(
	project: string,
	name: string,
	form: WorkflowForm | null,
	run: WorkflowRun | undefined,
): ReadonlyMap<string, string> {
	const ranId = run?.workflow_version_id ?? undefined;
	const head = useQuery({
		...storedWorkflowQueryOptions(project, name),
		staleTime: "static",
		enabled: ranId !== undefined,
	}).data;
	const isHead = head !== undefined && head.version.version_id === ranId;
	const version = useQuery({
		...getGetWorkflowQueryOptions(project, name, { version: ranId }),
		staleTime: "static",
		enabled: ranId !== undefined && head !== undefined && !isHead,
	}).data;
	const ran =
		ranId === undefined ? null : isHead ? head.workflow : version?.workflow;
	return useMemo(
		() => (form == null || ran == null ? NONE : findStaleSteps(form, ran)),
		[form, ran],
	);
}
