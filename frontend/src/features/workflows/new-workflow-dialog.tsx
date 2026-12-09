import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useNavigate } from "@tanstack/react-router";
import { toWorkflowName, WORKFLOW_NAME } from "@/features/workflows/names";
import {
	buildDraftKey,
	useWorkflowDraft,
} from "@/features/workflows/use-workflow-draft";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";

/** Names a new workflow, which stays a draft until its first save. */
export function NewWorkflowDialog({
	project,
	taken,
	open,
	onOpenChange,
}: {
	project: string;
	taken: readonly string[];
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-110">
				{open && (
					<NewWorkflowForm
						project={project}
						taken={taken}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function NewWorkflowForm({
	project,
	taken,
	onDone,
}: {
	project: string;
	taken: readonly string[];
	onDone: () => void;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	let suggestion = "new-workflow";
	for (let count = 2; taken.includes(suggestion); count += 1)
		suggestion = `new-workflow-${count}`;
	const form = useForm({
		defaultValues: { name: suggestion },
		onSubmit: ({ value }) => {
			const name = value.name.trim();
			useWorkflowDraft
				.getState()
				.reset(
					buildDraftKey(project, name),
					{ name, variables: [], steps: [] },
					undefined,
				);
			onDone();
			void navigate({
				to: "/projects/$project/workflows/$workflow",
				params: { project, workflow: name },
			});
		},
	});
	return (
		<form
			noValidate
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
		>
			<DialogHeader>
				<DialogTitle>{t`New workflow`}</DialogTitle>
				<DialogDescription>
					{t`It stays a draft on this computer until you save it.`}
				</DialogDescription>
			</DialogHeader>
			<form.Field
				name="name"
				validators={{
					onChange: ({ value }) =>
						!WORKFLOW_NAME.test(value.trim())
							? t`Use lower-case letters, digits and hyphens, starting with a letter.`
							: taken.includes(value.trim())
								? t`The project already has a workflow of that name.`
								: undefined,
				}}
			>
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor="new-workflow-name">{t`Name`}</Label>
						<Input
							id="new-workflow-name"
							value={field.state.value}
							className="font-mono"
							aria-invalid={field.state.meta.errors.length > 0 || undefined}
							onChange={(event) =>
								field.handleChange(toWorkflowName(event.target.value))
							}
							onBlur={field.handleBlur}
						/>
						{field.state.meta.errors.length > 0 && (
							<span role="alert" className="text-xs text-destructive">
								{String(field.state.meta.errors[0])}
							</span>
						)}
					</div>
				)}
			</form.Field>
			<form.Subscribe selector={(state) => state.canSubmit}>
				{(canSubmit) => (
					<DialogFooter>
						<Button type="button" variant="ghost" size="lg" onClick={onDone}>
							{t`Cancel`}
						</Button>
						<Button type="submit" size="lg" disabled={!canSubmit}>
							{t`Create workflow`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
