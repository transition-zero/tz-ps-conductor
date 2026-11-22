import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	type ComponentProps,
	type ReactNode,
	useEffect,
	useState,
} from "react";
import { useAppForm } from "#/features/forms/app-form";
import { DescriptionTextarea } from "#/features/forms/description-textarea";
import {
	FieldControl,
	FieldMessage,
	MessageInput,
} from "#/features/forms/field-message";
import { nameRefusal } from "#/features/forms/names";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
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
import {
	COPY_FIELDS,
	type CopyField,
	DraftNotCopied,
	suggestName,
	useCopyNetworkInto,
} from "./copy-network";
import {
	DestinationFields,
	useDestinationProject,
} from "./destination-project";

interface SaveAsNetworkDialogProps {
	project: string;
	name: string;
	versionId?: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function SaveAsNetworkButton({
	project,
	name,
	versionId,
	size,
	children,
}: {
	project: string;
	name: string;
	versionId: string;
	children: ReactNode;
} & Pick<ComponentProps<typeof Button>, "size">) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button variant="outline" size={size} onClick={() => setOpen(true)}>
				{children}
			</Button>
			<SaveAsNetworkDialog
				project={project}
				name={name}
				versionId={versionId}
				open={open}
				onOpenChange={setOpen}
			/>
		</>
	);
}

export function SaveAsNetworkDialog({
	project,
	name,
	versionId,
	open,
	onOpenChange,
}: SaveAsNetworkDialogProps) {
	const [submitting, setSubmitting] = useState(false);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) {
					onOpenChange(next);
				}
			}}
		>
			<DialogContent className="sm:max-w-lg">
				{open && (
					<SaveAsNetworkForm
						project={project}
						name={name}
						versionId={versionId}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SaveAsNetworkForm({
	project: source,
	name,
	versionId,
	onSubmittingChange,
	onDone,
}: {
	project: string;
	name: string;
	versionId: string | undefined;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { copy, land } = useCopyNetworkInto();
	const { refusal, reset, refuse, show, clear } = useRefusal<
		CopyField | "projectName"
	>();
	const {
		project,
		setProject,
		projectNames,
		projectSuggestion,
		ensure: createChosenProject,
	} = useDestinationProject(source, () => form.state.values.projectName, show);

	const form = useAppForm({
		defaultValues: {
			name: "",
			description: "",
			projectName: projectSuggestion,
		},
		onSubmit: async ({ value }) => {
			reset();
			onSubmittingChange(true);
			try {
				const target = await createChosenProject();
				if (target === undefined) {
					return;
				}
				let created: Network;
				try {
					created = await copy(
						{ project: source, name },
						{ ...value, project: target, versionId },
					);
				} catch (error) {
					refuse(error, COPY_FIELDS);
					return;
				}
				await land(created, source, onDone);
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const listed = useQuery(
		getListNetworksQueryOptions(project ?? "", {
			query: { enabled: project !== undefined },
		}),
	);
	const names = listed.data?.items.map((network) => network.name) ?? [];
	const suggestion = suggestName(name, names);

	useEffect(() => {
		if (!form.getFieldMeta("name")?.isDirty) {
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
		}
	}, [form, suggestion]);

	// The in-use check reads the chosen project's names, so a name typed for one
	// project is checked again when the project, or its listing, changes.
	useEffect(() => {
		if (listed.data !== undefined && form.getFieldMeta("name")?.isTouched) {
			void form.validateField("name", "change");
		}
	}, [form, listed.data]);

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
				<DialogTitle>Save as new network</DialogTitle>
				<DialogDescription>
					Copies {name} into a new network, in this project or another. Results
					are not copied.
				</DialogDescription>
			</DialogHeader>
			<DraftNotCopied project={source} name={name} />
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<FieldGroup>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(submitting) => (
						<DestinationFields
							form={form}
							fields={{ projectName: "projectName" }}
							idPrefix="save-as"
							project={project}
							projectNames={projectNames}
							suggestion={projectSuggestion}
							disabled={submitting}
							projectRefusal={refusal.fields.project}
							nameRefusal={refusal.fields.projectName}
							onChoose={(next) => {
								clear("project");
								clear("projectName");
								clear("name");
								setProject(next);
							}}
							onEditName={() => clear("projectName")}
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
								<FieldLabel htmlFor="save-as-name">Name</FieldLabel>
								<MessageInput
									id="save-as-name"
									error={message}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clear("name");
										field.handleChange(event.target.value);
									}}
								/>
							</Field>
						);
					}}
				</form.Field>
				<form.Field name="description">
					{(field) => {
						const message = refusal.fields.description;
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="save-as-description">
									Description
								</FieldLabel>
								<FieldControl error={message} place="top-end">
									<DescriptionTextarea
										id="save-as-description"
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(event) => {
											clear("description");
											field.handleChange(event.target.value);
										}}
									/>
								</FieldControl>
								<FieldMessage description="Saved with the new network's first version." />
							</Field>
						);
					}}
				</form.Field>
			</FieldGroup>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							disabled={submitting}
							onClick={onDone}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={submitting}>
							{submitting ? "Saving…" : "Save"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
