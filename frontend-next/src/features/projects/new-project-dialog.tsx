import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-composer/sdk/client";
import {
	getListProjectsQueryKey,
	getListProjectsQueryOptions,
	useCreateProject,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { useState } from "react";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { Textarea } from "@/ui/textarea";
import { toast } from "@/ui/toast";

export function NewProjectDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) onOpenChange(next);
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!submitting}>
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
	const projects = useQuery(getListProjectsQueryOptions({ limit: 200 }));

	const form = useForm({
		defaultValues: {
			name: projects.data
				? nextProjectName(
						t`Project`,
						projects.data.items.map((project) => project.name),
					)
				: "",
			description: "",
		},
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
				toast.add({ title: t`${name} created`, type: "success" });
				onDone();
				void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
				void navigate({
					to: "/projects/$project",
					params: { project: created.name },
				});
			} catch (error) {
				if (error instanceof ApiError && error.status === 409)
					setTaken(form.state.values.name.trim() === name);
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
					<div className="grid gap-1.5">
						<Label htmlFor="new-project-name">{t`Name`}</Label>
						<Input
							id="new-project-name"
							required
							value={field.state.value}
							placeholder={t`Vietnam power transition`}
							aria-invalid={taken}
							aria-describedby={taken ? "new-project-name-error" : undefined}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setTaken(false);
								field.handleChange(event.target.value);
							}}
						/>
						{taken && (
							<p
								id="new-project-name-error"
								role="alert"
								className="text-xs text-destructive"
							>
								{t`A project of that name already exists.`}
							</p>
						)}
					</div>
				)}
			</form.Field>
			<form.Field name="description">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor="new-project-description">{t`Description`}</Label>
						<Textarea
							id="new-project-description"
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
					</div>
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

function nextProjectName(base: string, names: readonly string[]) {
	const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const pattern = new RegExp(`^${escaped} (\\d+)$`, "i");
	const numbers = names.flatMap((name) => {
		const match = pattern.exec(name.trim());
		return match ? [Number(match[1])] : [];
	});
	return `${base} ${Math.max(0, ...numbers) + 1}`;
}
