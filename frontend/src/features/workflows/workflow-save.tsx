import { useQueryClient } from "@tanstack/react-query";
import type { StoredWorkflow } from "@tz-ps-composer/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-composer/sdk/generated/model/workflowForm";
import {
	useCreateWorkflow,
	useSaveWorkflow,
} from "@tz-ps-composer/sdk/generated/workflows/workflows";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import { storedWorkflowQueryOptions } from "./stored-workflow";

const RELOAD =
	"Someone else saved this workflow while you were editing it. Reload it, and make the edit again.";
const REFUSED = "The workflow could not be saved.";

export function SaveWorkflowButton({
	project,
	name,
	form,
	baseVersionId,
	onSaved,
}: {
	project: string;
	// The name the workflow is stored under, or undefined while it was never stored.
	name: string | undefined;
	form: WorkflowForm;
	baseVersionId: string | undefined;
	onSaved: (stored: StoredWorkflow) => void;
}) {
	const queryClient = useQueryClient();
	const create = useCreateWorkflow();
	// The version the editor opened, as the entity tag the route takes.
	const save = useSaveWorkflow({
		request: { headers: { "If-Match": `"${baseVersionId ?? ""}"` } },
	});
	const held = name === undefined ? create : save;
	const settle = async (stored: StoredWorkflow) => {
		queryClient.setQueryData(
			storedWorkflowQueryOptions(project, stored.name).queryKey,
			stored,
		);
		onSaved(stored);
	};
	return (
		<div className="flex flex-col items-end gap-2">
			<Button
				size="sm"
				disabled={held.isPending}
				onClick={() => {
					const body = { title: form.name, workflow: form };
					const write =
						name === undefined
							? create.mutateAsync({ project, data: body })
							: save.mutateAsync({ project, name, data: body });
					// The refusal is shown beside the button, so a rejection ends here.
					write.then(settle).catch(() => undefined);
				}}
			>
				Save workflow
			</Button>
			{held.isError && (
				<Alert variant="destructive">
					<AlertDescription>{readRefusal(held.error)}</AlertDescription>
				</Alert>
			)}
		</div>
	);
}

function readRefusal(error: unknown): string {
	const status = (error as { status?: unknown } | null)?.status;
	return status === 412 ? RELOAD : REFUSED;
}
