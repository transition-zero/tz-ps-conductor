import { useMutation } from "@tanstack/react-query";
import type { WorkflowCheck } from "@tz-ps-composer/sdk/generated/model/workflowCheck";
import type { WorkflowForm } from "@tz-ps-composer/sdk/generated/model/workflowForm";
import { checkWorkflow } from "@tz-ps-composer/sdk/generated/workflows/workflows";
import { useEffect, useRef, useState } from "react";

// A check runs on the server, so it waits for a pause in typing rather than running on
// every keystroke.
const PAUSE = 500;

export interface WorkflowCheckState {
	check: WorkflowCheck | undefined;
	isChecking: boolean;
	hasFailed: boolean;
}

/** The check of the form as it stands, run after each change and a pause. */
export function useWorkflowCheck(
	project: string,
	form: WorkflowForm,
): WorkflowCheckState {
	const run = useMutation({
		mutationFn: (held: WorkflowForm) =>
			checkWorkflow(project, { workflow: held }),
	});
	const [check, setCheck] = useState<WorkflowCheck | undefined>(undefined);
	const latest = useRef(run);
	latest.current = run;
	// Each form gets its own run, and a run that answers after a newer one began is
	// dropped: the mutations settle in any order, and the newest form is the one on screen.
	const generation = useRef(0);
	useEffect(() => {
		generation.current += 1;
		const held = generation.current;
		const timer = setTimeout(() => {
			latest.current
				.mutateAsync(form)
				.then((answer) => {
					if (held === generation.current) {
						setCheck(answer);
					}
				})
				.catch(() => undefined);
		}, PAUSE);
		return () => clearTimeout(timer);
	}, [form]);
	return { check, isChecking: run.isPending, hasFailed: run.isError };
}

export function readRefusalOf(
	check: WorkflowCheck | undefined,
	stepId: string,
	parameter: string | undefined,
): string | undefined {
	const refusal = check?.refusal;
	if (refusal == null || refusal.step_id !== stepId) {
		return undefined;
	}
	return refusal.parameter === (parameter ?? null)
		? refusal.message
		: undefined;
}
