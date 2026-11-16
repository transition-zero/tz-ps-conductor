import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import { useSaveWorkflowRunStepOutput } from "@tz-ps-composer/sdk/generated/workflow-runs/workflow-runs";
import { useState } from "react";
import { toast } from "sonner";
import { MessageInput } from "#/features/forms/field-message";
import { nameRefusal } from "#/features/forms/names";
import { mapProblem } from "#/features/forms/problem";
import { ProjectField } from "#/features/networks/project-field";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import {
	Field,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/ui/components/field";

export function SaveStepOutputDialog({
	runId,
	stepKey,
	open,
	onOpenChange,
}: {
	runId: string;
	stepKey: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			{/* The form holds the fields, and the dialog unmounts it on close, so a second
			    save opens on an empty form. */}
			<DialogContent className="sm:max-w-lg">
				<SaveStepOutputForm
					runId={runId}
					stepKey={stepKey}
					onClose={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

function SaveStepOutputForm({
	runId,
	stepKey,
	onClose,
}: {
	runId: string;
	stepKey: string;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const save = useSaveWorkflowRunStepOutput();
	const [project, setProject] = useState("");
	const [name, setName] = useState("");
	// A pristine field shows no refusal: "Enter a name" before the modeller has typed is
	// noise, not help.
	const [isNameTyped, setIsNameTyped] = useState(false);
	const [refusal, setRefusal] = useState<string | undefined>(undefined);
	const networks = useQuery({
		...getListNetworksQueryOptions(project),
		enabled: project !== "",
	});
	const taken = (networks.data?.items ?? []).map((each) => each.name);
	const problem = refusal ?? nameRefusal(name, taken, "A network");
	const shownProblem = isNameTyped ? problem : undefined;

	const submit = async () => {
		if (project === "") {
			return;
		}
		try {
			const saved = await save.mutateAsync({
				id: runId,
				data: { step_key: stepKey, as_new_network: { project, name } },
			});
			await queryClient.invalidateQueries({
				queryKey: getListNetworksQueryKey(project),
			});
			toast.success(`Saved ${saved.name}.`);
			onClose();
		} catch (error) {
			const { fields, form } = mapProblem(error, ["name"]);
			setRefusal(fields.name ?? form);
		}
	};

	return (
		<>
			<DialogHeader>
				<DialogTitle>Save output as new network</DialogTitle>
			</DialogHeader>
			<FieldGroup>
				<ProjectField
					id="save-step-output-project"
					label="Project"
					project={project === "" ? undefined : project}
					disabled={save.isPending}
					onChange={setProject}
				/>
				<Field data-invalid={shownProblem !== undefined}>
					<FieldLabel htmlFor="save-step-output-name">Name</FieldLabel>
					<MessageInput
						id="save-step-output-name"
						value={name}
						error={shownProblem}
						disabled={save.isPending}
						onChange={(event) => {
							setRefusal(undefined);
							setIsNameTyped(true);
							setName(event.target.value);
						}}
					/>
					{shownProblem !== undefined && (
						<FieldError>{shownProblem}</FieldError>
					)}
				</Field>
			</FieldGroup>
			<DialogFooter>
				<Button variant="outline" onClick={onClose} disabled={save.isPending}>
					Cancel
				</Button>
				<Button
					onClick={submit}
					disabled={save.isPending || project === "" || problem !== undefined}
				>
					{save.isPending ? "Saving…" : "Save network"}
				</Button>
			</DialogFooter>
		</>
	);
}
