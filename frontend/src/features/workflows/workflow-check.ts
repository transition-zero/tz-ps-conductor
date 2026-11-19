import { useMutation } from "@tanstack/react-query";
import type { WorkflowCheck } from "@tz-ps-conductor/sdk/generated/model/workflowCheck";
import type { WorkflowForm } from "@tz-ps-conductor/sdk/generated/model/workflowForm";
import { checkWorkflow } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect, useRef, useState } from "react";

// A check runs on the server, so it waits for a pause in typing rather than running on
// every keystroke.
const PAUSE = 500;

export interface WorkflowCheckState {
	check: WorkflowCheck | undefined;
	// The code of the last answer that carried one. A refused document answers none, so
	// without this the code on screen would go away on each refusal.
	code: string | undefined;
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
	const [code, setCode] = useState<string | undefined>(undefined);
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
					if (held !== generation.current) {
						return;
					}
					setCheck(answer);
					if (answer.code != null) {
						setCode(answer.code);
					}
				})
				.catch(() => undefined);
		}, PAUSE);
		return () => clearTimeout(timer);
	}, [form]);
	return { check, code, isChecking: run.isPending, hasFailed: run.isError };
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
