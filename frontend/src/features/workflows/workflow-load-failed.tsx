import { useLingui } from "@lingui/react/macro";
import {
	type ErrorComponentProps,
	isNotFound,
	useRouter,
} from "@tanstack/react-router";
import { ReadFailed } from "@/features/networks/read-failed";
import { WorkflowEditorNotice } from "@/features/workflows/workflow-editor-notice";

export function WorkflowLoadFailed({ error }: ErrorComponentProps) {
	if (isNotFound(error)) throw error;
	const { t } = useLingui();
	const router = useRouter();
	return (
		<WorkflowEditorNotice>
			<ReadFailed
				title={t`Could not load the workflow`}
				error={error}
				onRetry={() => void router.invalidate()}
				className="items-center"
			/>
		</WorkflowEditorNotice>
	);
}
