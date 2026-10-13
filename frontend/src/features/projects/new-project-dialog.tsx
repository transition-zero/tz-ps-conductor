import { PlusIcon } from "@phosphor-icons/react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import {
	nameRefusal,
	nextNewName,
	projectNameProblem,
} from "#/features/forms/names";
import { shownError, useRefusal } from "#/features/forms/refusal";
import type { Project } from "#/sdk/generated/model/project";
import {
	getListProjectsQueryKey,
	getListProjectsQueryOptions,
	useCreateProject,
} from "#/sdk/generated/projects/projects";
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
import { Input } from "#/ui/components/input";
import { Textarea } from "#/ui/components/textarea";
import { allProjectNames, FIRST_PROJECTS_PAGE } from "./project-pages";

type ProjectField = "name" | "description";

const FIELDS: readonly ProjectField[] = ["name", "description"];

interface NewProjectDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function NewProjectDialog({
	open,
	onOpenChange,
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
	onSubmittingChange,
	onDone,
}: {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createProject = useCreateProject();
	const { refusal, reset, refuse, clear } = useRefusal<ProjectField>();

	const first = useQuery(getListProjectsQueryOptions(FIRST_PROJECTS_PAGE));
	const names = useQueries(allProjectNames(first.data));
	const suggestion = nextNewName("New project", names);
	const [defaultName] = useState(suggestion);

	const form = useAppForm({
		defaultValues: { name: defaultName, description: "" },
		onSubmit: async ({ value }) => {
			reset();
			onSubmittingChange(true);
			try {
				let created: Project;
				try {
					created = await createProject.mutateAsync({
						data: { ...value, name: value.name.trim() },
					});
				} catch (error) {
					refuse(error, FIELDS);
					return;
				}
				await queryClient.invalidateQueries({
					queryKey: getListProjectsQueryKey(),
				});
				toast.success(`Created ${created.name}.`);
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
		if (!form.getFieldMeta("name")?.isDirty) {
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
		}
	}, [form, suggestion]);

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
				<DialogTitle>New project</DialogTitle>
				<DialogDescription>
					A name and, if you like, a description. Networks go in afterwards.
				</DialogDescription>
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
								<Input
									id="new-project-name"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clear("name");
										field.handleChange(event.target.value);
									}}
									aria-invalid={message !== undefined}
								/>
								<FieldMessage error={message} value={field.state.value} />
							</Field>
						);
					}}
				</form.Field>
				<form.Field name="description">
					{(field) => (
						<Field data-invalid={refusal.fields.description !== undefined}>
							<FieldLabel htmlFor="new-project-description">
								Description
							</FieldLabel>
							<Textarea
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
							<FieldMessage
								error={refusal.fields.description}
								description="Optional."
							/>
						</Field>
					)}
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
							{submitting ? "Creating…" : "Create project"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
