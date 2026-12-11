import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import {
	getGetProjectQueryKey,
	getProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListWorkflowsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useEffect, useMemo, useRef, useState } from "react";
import { NO_PLACEHOLDER, RESTING_INPUT } from "@/features/forms/constants";
import { FloatingField } from "@/features/forms/floating-field";
import { ReadFailed } from "@/features/networks/read-failed";
import { useNewWorkflow } from "@/features/workflows/use-new-workflow";
import {
	projectDraftsOf,
	useWorkflowDrafts,
} from "@/features/workflows/use-workflow-drafts";
import {
	storedWorkflowNames,
	suggestWorkflowName,
	workflowNameProblem,
	workflowsAvailable,
} from "@/features/workflows/utils";
import { isApiNotFound } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";

export function NewWorkflowDialog() {
	const project = useNewWorkflow((state) => state.project);
	const close = useNewWorkflow((state) => state.close);
	const queryClient = useQueryClient();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const available = workflowsAvailable(capabilities.data);
	// Read again once the dialog closes, so the page behind says the project has gone.
	const gone = useRef<string>(undefined);
	const finish = () => {
		if (gone.current !== undefined)
			void queryClient.invalidateQueries({
				queryKey: getGetProjectQueryKey(gone.current),
			});
		gone.current = undefined;
		close();
	};
	return (
		<Dialog
			open={project !== undefined && available}
			onOpenChange={(open) => !open && finish()}
		>
			<DialogContent className="sm:max-w-130">
				{project !== undefined && (
					<NewWorkflowForm
						project={project}
						onGone={() => {
							gone.current = project;
						}}
						onDone={finish}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function NewWorkflowForm({
	project,
	onGone,
	onDone,
}: {
	project: string;
	onGone: () => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const [gone, setGone] = useState(false);
	const [unkept, setUnkept] = useState(false);
	const projectDrafts = useWorkflowDrafts((state) =>
		projectDraftsOf(state.drafts, project),
	);
	const workflows = useQuery(getListWorkflowsQueryOptions(project));
	const taken = useMemo(
		() =>
			new Set([
				...storedWorkflowNames(workflows.data?.items ?? []),
				...Object.keys(projectDrafts),
			]),
		[workflows.data, projectDrafts],
	);

	const form = useForm({
		defaultValues: { name: "" },
		onSubmit: async ({ value }) => {
			const { session } = useNewWorkflow.getState();
			const current = () => useNewWorkflow.getState().session === session;
			const name = value.name.trim();
			setUnkept(false);
			// Read outside the project's query: its 404 would swap the page, and with it
			// this dialog, for the shell's not-found.
			const exists = () =>
				getProject(project).then(
					() => true,
					(error: unknown) => !isApiNotFound(error),
				);
			const found = await exists();
			if (!current()) return;
			setGone(!found);
			if (!found) {
				onGone();
				return;
			}
			const result = await workflows.refetch();
			if (!current()) return;
			if (result.isError || result.data === undefined) return;
			const stored = new Set(storedWorkflowNames(result.data.items));
			if (workflowNameProblem(name, stored) !== undefined) return;
			let vanished = false;
			const wanted = async () => {
				if (!current()) return false;
				vanished = !(await exists());
				return !vanished && current();
			};
			let created: boolean;
			try {
				created = await useWorkflowDrafts
					.getState()
					.create(project, name, { name, variables: [], steps: [] }, wanted);
			} catch {
				if (current()) setUnkept(true);
				return;
			}
			if (!current()) return;
			if (vanished) {
				setGone(true);
				onGone();
				return;
			}
			if (!created) return;
			onDone();
			void navigate({
				to: "/projects/$project/workflows/$workflow",
				params: { project, workflow: name },
				search: { draft: true },
			});
		},
	});

	const suggestion = workflows.data ? suggestWorkflowName(taken) : "";
	useEffect(() => {
		if (!form.getFieldMeta("name")?.isDirty && form.state.values.name === "")
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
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
				<DialogTitle>{t`New workflow`}</DialogTitle>
			</DialogHeader>
			<form.Field name="name">
				{(field) => {
					const problem =
						field.state.meta.isDirty || form.state.submissionAttempts > 0
							? workflowNameProblem(field.state.value.trim(), taken)
							: undefined;
					return (
						<FloatingField
							rests
							htmlFor="new-workflow-name"
							label={t`Name`}
							invalid={problem !== undefined}
							below={
								problem !== undefined && (
									<p
										id="new-workflow-name-error"
										role="alert"
										className="text-xs text-destructive"
									>
										{problem}
									</p>
								)
							}
						>
							<Input
								id="new-workflow-name"
								className={RESTING_INPUT}
								required
								value={field.state.value}
								placeholder={NO_PLACEHOLDER}
								aria-invalid={problem !== undefined}
								aria-describedby={
									problem !== undefined ? "new-workflow-name-error" : undefined
								}
								onBlur={field.handleBlur}
								onChange={(event) => {
									setGone(false);
									setUnkept(false);
									field.handleChange(event.target.value);
								}}
							/>
						</FloatingField>
					);
				}}
			</form.Field>
			{gone && (
				<p role="alert" className="text-sm text-destructive">
					{t`${project} no longer exists.`}
				</p>
			)}
			{unkept && (
				<p role="alert" className="text-sm text-destructive">
					{t`Could not keep the workflow in this browser.`}
				</p>
			)}
			{workflows.error && (
				<ReadFailed
					title={t`Could not load the workflows`}
					error={workflows.error}
					onRetry={() => void workflows.refetch()}
				/>
			)}
			<form.Subscribe
				selector={(state) =>
					state.isSubmitting ? null : state.values.name.trim()
				}
			>
				{(name) => (
					<DialogFooter>
						<Button type="button" variant="outline" size="lg" onClick={onDone}>
							{t`Cancel`}
						</Button>
						<Button
							type="submit"
							size="lg"
							disabled={
								workflows.data === undefined ||
								name === null ||
								name === "" ||
								workflowNameProblem(name, taken) !== undefined
							}
						>
							{t`Create`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
