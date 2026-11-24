import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";
import { checkWorkflow } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect, useState } from "react";
import { CHECK_PAUSE_MS } from "@/features/workflows/constants";

export interface WorkflowCheckState {
	refusal: WorkflowRefusal | null | undefined;
	// The code of the last check that passed, so a refusal does not blank the Code tab.
	code: string | undefined;
	isChecking: boolean;
	// Whether `code` is the code of the draft as it stands.
	isCodeCurrent: boolean;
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
				{ workflow: JSON.parse(settled ?? "{}") as WorkflowForm },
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
		refusal: check.data?.refusal,
		code,
		isChecking,
		isCodeCurrent: !isChecking && answered != null,
	};
}
