import { useQueryClient } from "@tanstack/react-query";
import type { StoredWorkflow } from "@tz-ps-composer/sdk/generated/model/storedWorkflow";
import type { WorkflowForm } from "@tz-ps-composer/sdk/generated/model/workflowForm";
import {
	useCreateWorkflow,
	useSaveWorkflow,
} from "@tz-ps-composer/sdk/generated/workflows/workflows";
import { toast } from "sonner";
import { readProblem } from "#/features/forms/problem";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	storedWorkflowListQueryOptions,
	storedWorkflowQueryOptions,
} from "./stored-workflow";

const RELOAD =
	"Someone else saved this workflow while you were editing it. Reload it, and make the edit again.";
const NAME_IN_USE =
	"This project already stores a workflow of that name. Give it another name.";
const NO_VERSION =
	"The editor does not know which version it opened. Reload the page, and make the edit again.";
const REFUSED = "The workflow could not be saved.";
const SAVED = "Saved.";
const REFUSED_DRAFT =
	"The check refuses this workflow. Fix the step the graph marks, then save.";

export function SaveWorkflowButton({
	project,
	name,
	form,
	baseVersionId,
	isChanged,
	isRefused,
	onSaved,
}: {
	project: string;
	// The name the workflow is stored under, or undefined while it was never stored.
	name: string | undefined;
	form: WorkflowForm;
	baseVersionId: string | undefined;
	// False while the draft is what the project already stores, so a save would write the
	// same version again.
	isChanged: boolean;
	// True while the check refuses the draft, so the server would refuse the save too.
	isRefused: boolean;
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
		// A save under another name moves the workflow, so the listing holds a name the
		// project no longer stores until it is read again.
		await queryClient.invalidateQueries({
			queryKey: storedWorkflowListQueryOptions(project).queryKey,
		});
		toast(SAVED);
		onSaved(stored);
	};
	return (
		<div className="flex flex-col items-end gap-2">
			<Button
				size="sm"
				disabled={
					held.isPending || form.name.trim() === "" || !isChanged || isRefused
				}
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
			{isRefused && <p className="text-destructive text-sm">{REFUSED_DRAFT}</p>}
			{held.isError && (
				<Alert variant="destructive">
					<AlertDescription>{readRefusal(held.error)}</AlertDescription>
				</Alert>
			)}
		</div>
	);
}

/** Each status the create and the save answer, as a sentence the modeller can act on.
 * The server names the thing that is gone or the parameter it refused, so 404 and 422
 * carry its own words. */
function readRefusal(error: unknown): string {
	switch ((error as { status?: unknown } | null)?.status) {
		case 404:
		case 422:
			return readProblem(error)?.detail ?? REFUSED;
		case 409:
			return NAME_IN_USE;
		case 412:
			return RELOAD;
		case 428:
			return NO_VERSION;
		default:
			return REFUSED;
	}
}
