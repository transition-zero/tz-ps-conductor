import { PlusIcon } from "@phosphor-icons/react";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import type { Project } from "#/sdk/generated/model/project";
import type { ProjectPage } from "#/sdk/generated/model/projectPage";
import {
	getListProjectsQueryKey,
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
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { Textarea } from "#/ui/components/textarea";
import { nextNewProjectName, projectNameProblem } from "./names";
import { mapProblem, type ProblemMapping } from "./problem";

type ProjectField = "name" | "description";

const FIELDS: readonly ProjectField[] = ["name", "description"];

export interface NewProjectDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

/** Opens a fresh form on each opening, discarding entered values when closed. */
export function NewProjectDialog({
	open,
	onOpenChange,
}: NewProjectDialogProps) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				{open && <NewProjectForm onDone={() => onOpenChange(false)} />}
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

/**
 * Suggests a name from cached project pages and displays create-request failures
 * as field or form messages. After creation, invalidates the listing, announces
 * success, calls `onDone`, and navigates to the project. Later failures are not
 * caught as creation refusals. Cancel also calls `onDone` without creating.
 */
function NewProjectForm({ onDone }: { onDone: () => void }) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createProject = useCreateProject();
	const [refusal, setRefusal] = useState<ProblemMapping<ProjectField>>({
		fields: {},
	});

	const [defaultName] = useState(() =>
		nextNewProjectName(
			queryClient
				.getQueriesData<ProjectPage>({ queryKey: getListProjectsQueryKey() })
				.flatMap(
					([, page]) => page?.items.map((project) => project.name) ?? [],
				),
		),
	);

	const form = useForm({
		defaultValues: { name: defaultName, description: "" },
		onSubmit: async ({ value }) => {
			setRefusal({ fields: {} });
			let created: Project;
			try {
				created = await createProject.mutateAsync({ data: value });
			} catch (error) {
				setRefusal(mapProblem(error, FIELDS));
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
		},
	});

	const clearRefusal = (field: ProjectField) =>
		setRefusal((current) => ({
			...current,
			fields: { ...current.fields, [field]: undefined },
		}));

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
					validators={{ onChange: ({ value }) => projectNameProblem(value) }}
				>
					{(field) => {
						const message =
							refusal.fields.name ??
							(field.state.meta.isTouched
								? field.state.meta.errors[0]
								: undefined);
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="new-project-name">Name</FieldLabel>
								<Input
									id="new-project-name"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clearRefusal("name");
										field.handleChange(event.target.value);
									}}
									aria-invalid={message !== undefined}
								/>
								<FieldError>{message}</FieldError>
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
									clearRefusal("description");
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
							{refusal.fields.description !== undefined ? (
								<FieldError>{refusal.fields.description}</FieldError>
							) : (
								<FieldDescription>Optional.</FieldDescription>
							)}
						</Field>
					)}
				</form.Field>
			</FieldGroup>
			<DialogFooter>
				<Button type="button" variant="outline" onClick={onDone}>
					Cancel
				</Button>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(submitting) => (
						<Button type="submit" disabled={submitting}>
							{submitting ? "Creating…" : "Create project"}
						</Button>
					)}
				</form.Subscribe>
			</DialogFooter>
		</form>
	);
}
