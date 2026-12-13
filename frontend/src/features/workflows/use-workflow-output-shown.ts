import { SMALL_VALUE_CHARS } from "@/features/workflows/constants";
import { useWorkflowPasses } from "@/features/workflows/use-workflow-passes";
import { useWorkflowStepPreview } from "@/features/workflows/use-workflow-step-preview";

/** Whether the card under the use `path` shows: as Output last left it, else when its value is small. */
export function useWorkflowOutputShown(path: string): boolean {
	const data = useWorkflowStepPreview(path)?.query.data;
	const chosen = useWorkflowPasses((state) => state.openOutputs[path]);
	const isSmall =
		data?.value !== null &&
		data?.value !== undefined &&
		JSON.stringify(data.value).length <= SMALL_VALUE_CHARS;
	return chosen ?? isSmall;
}
