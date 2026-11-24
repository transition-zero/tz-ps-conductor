import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { useSaveWorkflowRunStepOutput } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { MessageInput } from "#/features/forms/field-message";
import { nameRefusal, nextNewName } from "#/features/forms/names";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { invalidateNetworkLists } from "#/features/networks/network-lists";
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
	const [submitting, setSubmitting] = useState(false);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				// A request that finishes after a close would otherwise shut a reopened dialog.
				if (next || !submitting) {
					onOpenChange(next);
				}
			}}
		>
			{/* The form holds the fields, and the dialog unmounts it on close, so a second
			    save opens on an empty form. */}
			<DialogContent className="sm:max-w-lg">
				{open && (
					<SaveStepOutputForm
						runId={runId}
						stepKey={stepKey}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SaveStepOutputForm({
	runId,
	stepKey,
	onSubmittingChange,
	onDone,
}: {
	runId: string;
	stepKey: string;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const save = useSaveWorkflowRunStepOutput();
	const { refusal, reset, refuse, clear } = useRefusal<"name">();
	const [project, setProject] = useState("");
	const [isNameTyped, setIsNameTyped] = useState(false);
	const networks = useQuery({
		...getListNetworksQueryOptions(project),
		enabled: project !== "",
	});
	const names = networks.data?.items.map((each) => each.name) ?? [];

	const form = useAppForm({
		defaultValues: { name: "" },
		onSubmit: async ({ value }) => {
			if (project === "") {
				return;
			}
			reset();
			onSubmittingChange(true);
			try {
				const saved = await save.mutateAsync({
					id: runId,
					data: {
						step_key: stepKey,
						as_new_network: { project, name: value.name.trim() },
					},
				});
				// Inside the submission, so the controls stay disabled until the listings are
				// fresh; a Save enabled before then would write a second network.
				await invalidateNetworkLists(queryClient, project);
				toast.success(`Saved ${saved.name}.`);
				onDone();
			} catch (error) {
				refuse(error, ["name"]);
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	// The listing of the chosen project arrives after the choice, so both the suggested
	// name and the check for a name already in use wait for it.
	useEffect(() => {
		const listed = networks.data;
		if (listed === undefined) {
			return;
		}
		if (isNameTyped) {
			void form.validateField("name", "change");
		} else {
			form.setFieldValue(
				"name",
				nextNewName(
					"New network",
					listed.items.map((each) => each.name),
				),
			);
		}
	}, [networks.data, isNameTyped, form]);

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>Save output as new network</DialogTitle>
			</DialogHeader>
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<FieldGroup>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(submitting) => (
						<ProjectField
							id="save-step-output-project"
							label="Project"
							project={project === "" ? undefined : project}
							disabled={submitting}
							onChange={(next) => {
								// The name was refused for the old project, and it may be free in
								// the new one.
								clear("name");
								setProject(next);
							}}
						/>
					)}
				</form.Subscribe>
				<form.Field
					name="name"
					validators={{
						onChange: ({ value }) => nameRefusal(value, names, "network"),
					}}
				>
					{(field) => {
						const message = shownError(refusal.fields.name, field.state.meta);
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="save-step-output-name">Name</FieldLabel>
								<MessageInput
									id="save-step-output-name"
									error={message}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clear("name");
										setIsNameTyped(true);
										field.handleChange(event.target.value);
									}}
								/>
							</Field>
						);
					}}
				</form.Field>
			</FieldGroup>
			<form.Subscribe
				selector={(state) => [state.isSubmitting, state.canSubmit] as const}
			>
				{([submitting, canSubmit]) => (
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={submitting}
							onClick={onDone}
						>
							Cancel
						</Button>
						<Button
							type="submit"
							disabled={submitting || project === "" || !canSubmit}
						>
							{submitting ? "Saving…" : "Save network"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
