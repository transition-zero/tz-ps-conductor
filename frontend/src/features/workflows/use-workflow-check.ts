import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { PlacedError } from "@tz-ps-conductor/sdk/generated/model/placedError";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import type { WorkflowFunctionSignature } from "@tz-ps-conductor/sdk/generated/model/workflowFunctionSignature";
import { checkWorkflow } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect, useMemo, useState } from "react";
import { CHECK_PAUSE_MS } from "@/features/workflows/constants";

export interface CheckedFunctions {
	signatures: readonly WorkflowFunctionSignature[];
	// The form, as JSON, whose check gave `signatures`.
	form: string;
}

export interface WorkflowCheckState {
	refusal: PlacedError | null | undefined;
	// The code of the last check that passed, so a refusal does not blank the Code tab.
	code: string | undefined;
	// Whether `code` is the code of the form as it stands.
	isCodeCurrent: boolean;
	// The signatures the last check that passed gave, so a refusal does not lose them.
	functions: CheckedFunctions | undefined;
	// Whether `code` is the stored code of the stored form, unchanged, with no check passed.
	isStoredCode: boolean;
	// Whether the last check got no answer, as when the server went away.
	hasFailed: boolean;
	// Whether no answer, nor failure, for the form as it stands is held yet.
	isChecking: boolean;
	retry: () => void;
}

/**
 * The form checked by the server a pause after it last changed; the first check of a
 * form runs at once. The stored workflow's code is shown until a check passes, and is
 * the code of a null form, which is never checked. Its state belongs to one workflow:
 * remount the caller when the workflow it shows changes.
 */
export function useWorkflowCheck(
	project: string,
	form: WorkflowForm | null,
	stored?: Pick<StoredWorkflow, "code" | "workflow">,
): WorkflowCheckState {
	const text = form === null ? undefined : JSON.stringify(form);
	const seedCode = stored?.code;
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
	// An answer, or a failure, counts only for the form as it stands, never a placeholder.
	const isCurrent =
		settled === text && !check.isPlaceholderData && !check.isFetching;
	const answered = isCurrent ? check.data?.code : undefined;
	const [passed, setPassed] = useState<string>();
	useEffect(() => {
		if (answered != null) setPassed(answered);
	}, [answered]);
	const answeredSignatures = isCurrent
		? (check.data?.functions ?? undefined)
		: undefined;
	const answeredFunctions = useMemo(
		() =>
			answeredSignatures === undefined || text === undefined
				? undefined
				: { signatures: answeredSignatures, form: text },
		[answeredSignatures, text],
	);
	const [passedFunctions, setPassedFunctions] = useState<CheckedFunctions>();
	useEffect(() => {
		if (answeredFunctions !== undefined) setPassedFunctions(answeredFunctions);
	}, [answeredFunctions]);
	if (text === undefined)
		return {
			refusal: null,
			code: seedCode,
			isCodeCurrent: true,
			functions: undefined,
			isStoredCode: seedCode !== undefined,
			hasFailed: false,
			isChecking: false,
			retry: () => {},
		};
	return {
		refusal: isCurrent ? check.data?.refusal : undefined,
		code: answered ?? passed ?? seedCode,
		isCodeCurrent: answered != null,
		functions: answeredFunctions ?? passedFunctions,
		isStoredCode:
			answered == null &&
			passed === undefined &&
			seedCode !== undefined &&
			stored?.workflow != null &&
			text === JSON.stringify(stored.workflow),
		hasFailed: isCurrent && check.isError,
		isChecking: !isCurrent || !(check.isSuccess || check.isError),
		retry: () => void check.refetch(),
	};
}
