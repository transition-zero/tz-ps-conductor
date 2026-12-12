import type { ReactNode } from "react";
import {
	WorkflowRunContext,
	type WorkflowRunContextValue,
} from "@/features/workflows/use-workflow-run-context";

export function WorkflowRunProvider({
	value,
	children,
}: {
	value: WorkflowRunContextValue;
	children: ReactNode;
}) {
	return <WorkflowRunContext value={value}>{children}</WorkflowRunContext>;
}
