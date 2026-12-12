import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { PlacedError } from "@tz-ps-conductor/sdk/generated/model/placedError";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { checkWorkflow } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect, useState } from "react";
import { CHECK_PAUSE_MS } from "@/features/workflows/constants";

export interface WorkflowCheckState {
	refusal: PlacedError | null | undefined;
	// The code of the last check that passed, so a refusal does not blank the Code tab.
	code: string | undefined;
	isChecking: boolean;
	// Whether `code` is the code of the form as it stands.
	isCodeCurrent: boolean;
	// Whether the last check got no answer, as when the server went away.
	hasFailed: boolean;
	retry: () => void;
}

/**
 * The form checked by the server a pause after it last changed; the first check of a
 * form runs at once. `seedCode` is the code shown until a check passes, and the code of
 * a null form, which is never checked.
 */
export function useWorkflowCheck(
	project: string,
	form: WorkflowForm | null,
	seedCode?: string,
): WorkflowCheckState {
	const text = form === null ? undefined : JSON.stringify(form);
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
	const answered = check.data?.code;
	const [passed, setPassed] = useState<string>();
	useEffect(() => {
		if (answered != null) setPassed(answered);
	}, [answered]);
	const isChecking = settled !== text || check.isFetching;
	return {
		refusal: text === undefined ? null : check.data?.refusal,
		code: passed ?? seedCode,
		isChecking,
		isCodeCurrent: text === undefined || (!isChecking && answered != null),
		hasFailed: check.isError && !check.isFetching,
		retry: () => void check.refetch(),
	};
}
