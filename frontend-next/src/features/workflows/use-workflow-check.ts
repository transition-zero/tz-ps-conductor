import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";
import { checkWorkflow } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect, useState } from "react";
import { CHECK_PAUSE_MS } from "@/features/workflows/constants";
import { toWireForm } from "@/features/workflows/functions";
import { readLocatedStep } from "@/features/workflows/refusals";

export interface WorkflowCheckState {
	refusal: WorkflowRefusal | null | undefined;
	// The code of the last check that passed, so a refusal does not blank the Code tab.
	code: string | undefined;
	isChecking: boolean;
	// Whether `code` is the code of the draft as it stands.
	isCodeCurrent: boolean;
	// Whether the last check got no answer, as when the server went away.
	hasFailed: boolean;
}

// A refusal that names no step lands on the node its location points into.
function placeRefusal(
	refusal: WorkflowRefusal | null | undefined,
	text: string | undefined,
): WorkflowRefusal | null | undefined {
	if (refusal == null || refusal.step_id !== null || text === undefined)
		return refusal;
	const stepId = readLocatedStep(
		refusal.location,
		JSON.parse(text) as WorkflowForm,
	);
	return stepId === undefined ? refusal : { ...refusal, step_id: stepId };
}

/** The draft checked by the server, after a pause in the editing. */
export function useWorkflowCheck(
	project: string,
	form: WorkflowForm | undefined,
): WorkflowCheckState {
	const text = form === undefined ? undefined : JSON.stringify(form);
	const [settled, setSettled] = useState(text);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(text), CHECK_PAUSE_MS);
		return () => clearTimeout(timer);
	}, [text]);
	const check = useQuery({
		queryKey: ["workflow-check", project, settled],
		queryFn: ({ signal }) =>
			checkWorkflow(
				project,
				{ workflow: toWireForm(JSON.parse(settled ?? "{}") as WorkflowForm) },
				{ signal },
			),
		enabled: settled !== undefined,
		placeholderData: keepPreviousData,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const [code, setCode] = useState<string>();
	const answered = check.data?.code;
	useEffect(() => {
		if (answered != null) setCode(answered);
	}, [answered]);
	const isChecking = settled !== text || check.isFetching;
	return {
		refusal: placeRefusal(check.data?.refusal, settled),
		code,
		isChecking,
		isCodeCurrent: !isChecking && answered != null,
		hasFailed: check.isError && !check.isFetching,
	};
}
