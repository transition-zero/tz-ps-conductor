import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import {
	getListProjectsQueryKey,
	useCreateProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { useEffect, useState } from "react";
import {
	NO_PLACEHOLDER,
	RESTING_INPUT,
	RESTING_TEXTAREA,
} from "@/features/forms/constants";
import { FloatingField } from "@/features/forms/floating-field";
import { nextNewName } from "@/features/forms/names";
import { track } from "@/features/product-tips/track";
import { useNewProject } from "@/features/projects/use-new-project";
import { allProjectsQueryOptions } from "@/features/projects/utils";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Textarea } from "@/ui/textarea";
import { toast } from "@/ui/toast";

export function NewProjectDialog() {
	const open = useNewProject((state) => state.open);
	const onOpenChange = (next: boolean) =>
		useNewProject.setState({ open: next });
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) onOpenChange(next);
			}}
		>
			<DialogContent
				className="sm:max-w-130 [&_[data-slot=dialog-close]_svg:not([class*='size-'])]:size-3.5"
				showCloseButton={!submitting}
			>
				<NewProjectForm
					onSubmittingChange={setSubmitting}
					onDone={() => onOpenChange(false)}
				/>
			</DialogContent>
		</Dialog>
	);
}

function NewProjectForm({
	onSubmittingChange,
	onDone,
}: {
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createProject = useCreateProject();
	const [taken, setTaken] = useState(false);
	const [problem, setProblem] = useState<string>();
	const projects = useQuery(allProjectsQueryOptions());
	const suggestion = projects.data
		? nextNewName(
				t`Project`,
				projects.data.items.map((project) => project.name),
			)
		: "";

	const form = useForm({
		defaultValues: { name: "", description: "" },
		onSubmit: async ({ value }) => {
			setProblem(undefined);
			onSubmittingChange(true);
			const name = value.name.trim();
			try {
				const created = await createProject.mutateAsync({
					data: {
						name,
						description: value.description.trim(),
					},
				});
				track("project_created", { source: "dialog" });
				toast.add({ title: t`${name} created`, type: "success" });
				onDone();
				void queryClient.invalidateQueries({
					queryKey: getListProjectsQueryKey(),
				});
				void navigate({
					to: "/projects/$project",
					params: { project: created.name },
				});
			} catch (error) {
				if (
					error instanceof ApiError &&
					error.status === 409 &&
					form.state.values.name.trim() === name
				)
					setTaken(true);
				else
					setProblem(
						problemOf(error)?.detail ??
							t`Could not create the project. Try again.`,
					);
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	useEffect(() => {
		if (!form.getFieldMeta("name")?.isDirty && form.state.values.name === "")
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
	}, [form, suggestion]);

	const submit = () => {
		if (!form.state.isSubmitting && form.state.values.name.trim() !== "")
			void form.handleSubmit();
	};

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>{t`New project`}</DialogTitle>
			</DialogHeader>
			{problem !== undefined && (
				<p
					role="alert"
					className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{problem}
				</p>
			)}
			<form.Field name="name">
				{(field) => (
					<FloatingField
						rests
						htmlFor="new-project-name"
						label={t`Name`}
						invalid={taken}
						below={
							taken && (
								<p
									id="new-project-name-error"
									role="alert"
									className="text-xs text-destructive"
								>
									{t`A project of that name already exists.`}
								</p>
							)
						}
					>
						<Input
							id="new-project-name"
							className={RESTING_INPUT}
							required
							value={field.state.value}
							placeholder={NO_PLACEHOLDER}
							aria-invalid={taken}
							aria-describedby={taken ? "new-project-name-error" : undefined}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setTaken(false);
								field.handleChange(event.target.value);
							}}
						/>
					</FloatingField>
				)}
			</form.Field>
			<form.Field name="description">
				{(field) => (
					<FloatingField
						rests
						htmlFor="new-project-description"
						label={t`Description`}
						invalid={false}
					>
						<Textarea
							id="new-project-description"
							className={RESTING_TEXTAREA}
							rows={3}
							value={field.state.value}
							placeholder={t`What question this project answers.`}
							onBlur={field.handleBlur}
							onChange={(event) => field.handleChange(event.target.value)}
							onKeyDown={(event) => {
								if (
									event.key === "Enter" &&
									!event.shiftKey &&
									!event.nativeEvent.isComposing
								) {
									event.preventDefault();
									submit();
								}
							}}
						/>
					</FloatingField>
				)}
			</form.Field>
			<form.Subscribe
				selector={(state) =>
					[state.values.name.trim() === "", state.isSubmitting] as const
				}
			>
				{([blank, submitting]) => (
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							size="lg"
							disabled={submitting}
							onClick={onDone}
						>
							{t`Cancel`}
						</Button>
						<Button type="submit" size="lg" disabled={blank || submitting}>
							{t`Create project`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
