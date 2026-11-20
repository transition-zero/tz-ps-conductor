import { PlusIcon } from "@phosphor-icons/react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getGetProjectQueryKey,
	getListProjectsQueryKey,
	getListProjectsQueryOptions,
	useCreateProject,
	useUpdateProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { DescriptionTextarea } from "#/features/forms/description-textarea";
import { FieldControl, MessageInput } from "#/features/forms/field-message";
import {
	nameRefusal,
	nextNewName,
	projectNameProblem,
} from "#/features/forms/names";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { track } from "#/features/product-tips/track";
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
import { allProjectNames, FIRST_PROJECTS_PAGE } from "./project-pages";
import { removeQueriesUnder } from "./remove-queries-under";

type ProjectField = "name" | "description";

const FIELDS: readonly ProjectField[] = ["name", "description"];

interface NewProjectDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	// Renames this project instead: the name alone, starting from its own.
	renaming?: string;
	// Called with the new project's name in place of going to its page.
	onCreated?: (project: string) => void;
}

export function NewProjectDialog({
	open,
	onOpenChange,
	renaming,
	onCreated,
}: NewProjectDialogProps) {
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
			<DialogContent className="sm:max-w-md">
				{open && (
					<NewProjectForm
						renaming={renaming}
						onCreated={onCreated}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

export function NewProjectButton({
	size = "lg",
	className,
}: {
	size?: "default" | "lg";
	className?: string;
}) {
	const [open, setOpen] = useState(false);

	return (
		<>
			<Button size={size} className={className} onClick={() => setOpen(true)}>
				<PlusIcon />
				New project
			</Button>
			<NewProjectDialog open={open} onOpenChange={setOpen} />
		</>
	);
}

function NewProjectForm({
	renaming,
	onCreated,
	onSubmittingChange,
	onDone,
}: {
	renaming: string | undefined;
	onCreated: ((project: string) => void) | undefined;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createProject = useCreateProject();
	const updateProject = useUpdateProject();
	const { refusal, reset, refuse, clear } = useRefusal<ProjectField>();

	const first = useQuery(getListProjectsQueryOptions(FIRST_PROJECTS_PAGE));
	const names = useQueries(allProjectNames(first.data)).filter(
		(name) => name !== renaming,
	);
	const suggestion = nextNewName("New project", names);
	const [defaultName] = useState(renaming ?? suggestion);

	const rename = async (project: string, name: string) => {
		let renamed: Project;
		try {
			renamed = await updateProject.mutateAsync({ project, data: { name } });
		} catch (error) {
			refuse(error, FIELDS);
			return;
		}
		track("project_renamed");
		// The old name's queries go only after leaving: the still-mounted page would
		// refetch them and throw to the not-found state.
		queryClient.setQueryData(getGetProjectQueryKey(renamed.name), renamed);
		await queryClient.invalidateQueries({
			queryKey: getListProjectsQueryKey(),
		});
		onDone();
		await navigate({
			to: "/projects/$project",
			params: { project: renamed.name },
			replace: true,
		});
		removeQueriesUnder(queryClient, getGetProjectQueryKey(project)[0]);
		toast.success(`Renamed ${project} to ${renamed.name}.`);
	};

	const form = useAppForm({
		defaultValues: { name: defaultName, description: "" },
		onSubmit: async ({ value }) => {
			reset();
			onSubmittingChange(true);
			try {
				const name = value.name.trim();
				if (renaming !== undefined) {
					if (name === renaming) {
						onDone();
					} else {
						await rename(renaming, name);
					}
					return;
				}
				let created: Project;
				try {
					created = await createProject.mutateAsync({
						data: { ...value, name },
					});
				} catch (error) {
					refuse(error, FIELDS);
					return;
				}
				track("project_created");
				await queryClient.invalidateQueries({
					queryKey: getListProjectsQueryKey(),
				});
				toast.success(`Created ${created.name}.`);
				if (onCreated !== undefined) {
					onCreated(created.name);
					onDone();
					return;
				}
				onDone();
				await navigate({
					to: "/projects/$project",
					params: { project: created.name },
				});
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	useEffect(() => {
		if (renaming === undefined && !form.getFieldMeta("name")?.isDirty) {
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
		}
	}, [form, suggestion, renaming]);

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
				<DialogTitle>
					{renaming === undefined ? "New project" : "Rename project"}
				</DialogTitle>
			</DialogHeader>
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<FieldGroup>
				<form.Field
					name="name"
					validators={{
						onChange: ({ value }) =>
							nameRefusal(value, names, "project", projectNameProblem),
					}}
				>
					{(field) => {
						const message = shownError(refusal.fields.name, field.state.meta);
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="new-project-name">Name</FieldLabel>
								<MessageInput
									id="new-project-name"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clear("name");
										field.handleChange(event.target.value);
									}}
									error={message}
								/>
							</Field>
						);
					}}
				</form.Field>
				{renaming === undefined && (
					<form.Field name="description">
						{(field) => (
							<Field data-invalid={refusal.fields.description !== undefined}>
								<FieldLabel htmlFor="new-project-description">
									Description
								</FieldLabel>
								<FieldControl
									error={refusal.fields.description}
									place="top-end"
								>
									<DescriptionTextarea
										id="new-project-description"
										value={field.state.value}
										onChange={(event) => {
											clear("description");
											field.handleChange(event.target.value);
										}}
										onKeyDown={(event) => {
											if (
												event.key === "Enter" &&
												!event.shiftKey &&
												!event.nativeEvent.isComposing
											) {
												event.preventDefault();
												if (!form.state.isSubmitting) {
													void form.handleSubmit();
												}
											}
										}}
									/>
								</FieldControl>
							</Field>
						)}
					</form.Field>
				)}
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
							{renaming === undefined
								? submitting
									? "Creating…"
									: "Create project"
								: submitting
									? "Renaming…"
									: "Rename"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
