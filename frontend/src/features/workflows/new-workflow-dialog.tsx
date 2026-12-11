import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { getListWorkflowsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { useEffect, useMemo } from "react";
import { NO_PLACEHOLDER, RESTING_INPUT } from "@/features/forms/constants";
import { FloatingField } from "@/features/forms/floating-field";
import { useNewWorkflow } from "@/features/workflows/use-new-workflow";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	buildDraftKey,
	listProjectDrafts,
	suggestWorkflowName,
	workflowNameProblem,
} from "@/features/workflows/utils";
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
	return (
		<Dialog
			open={project !== undefined}
			onOpenChange={(open) => !open && close()}
		>
			<DialogContent className="sm:max-w-130">
				{project !== undefined && (
					<NewWorkflowForm project={project} onDone={close} />
				)}
			</DialogContent>
		</Dialog>
	);
}

function NewWorkflowForm({
	project,
	onDone,
}: {
	project: string;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const drafts = useWorkflowDrafts((state) => state.drafts);
	const workflows = useQuery(getListWorkflowsQueryOptions(project));
	const taken = useMemo(
		() =>
			new Set([
				...(workflows.data?.items.flatMap(({ name, version }) =>
					version === null ? [] : [name],
				) ?? []),
				...listProjectDrafts(drafts, project).map(({ name }) => name),
			]),
		[workflows.data, drafts, project],
	);

	const form = useForm({
		defaultValues: { name: "" },
		onSubmit: ({ value }) => {
			const name = value.name.trim();
			useWorkflowDrafts.getState().reset(buildDraftKey(project, name), {
				name,
				variables: [],
				steps: [],
			});
			onDone();
			void navigate({
				to: "/projects/$project/workflows/$workflow",
				params: { project, workflow: name },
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
					const problem = field.state.meta.isDirty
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
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</FloatingField>
					);
				}}
			</form.Field>
			<form.Subscribe selector={(state) => state.values.name.trim()}>
				{(name) => (
					<DialogFooter>
						<Button type="button" variant="ghost" size="lg" onClick={onDone}>
							{t`Cancel`}
						</Button>
						<Button
							type="submit"
							size="lg"
							disabled={
								name === "" || workflowNameProblem(name, taken) !== undefined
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
