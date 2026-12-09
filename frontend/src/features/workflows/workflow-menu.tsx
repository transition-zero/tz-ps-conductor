import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { getListWorkflowsQueryKey } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	copyWorkflow,
	getWorkflow,
	saveWorkflow,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useState } from "react";
import { toWorkflowName, WORKFLOW_NAME } from "@/features/workflows/names";
import {
	buildDraftKey,
	useWorkflowDraft,
} from "@/features/workflows/use-workflow-draft";
import { WorkflowHistory } from "@/features/workflows/workflow-history";
import { problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CopyIcon,
	EllipsisIcon,
	HistoryIcon,
	PencilLineIcon,
} from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { toast } from "@/ui/toast";

type Open = "copy" | "rename" | "history" | undefined;

/** A stored workflow's ⋯ menu on the list: copy, rename, and its history. */
export function WorkflowMenu({
	project,
	name,
	currentVersionId,
	taken,
}: {
	project: string;
	name: string;
	currentVersionId: string;
	taken: readonly string[];
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState<Open>();
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					aria-label={t`More for ${name}`}
					render={<Button variant="ghost" size="icon-sm" />}
				>
					<EllipsisIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-48">
					<DropdownMenuItem onClick={() => setOpen("copy")}>
						<CopyIcon />
						{t`Copy…`}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => setOpen("rename")}>
						<PencilLineIcon />
						{t`Rename…`}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => setOpen("history")}>
						<HistoryIcon />
						{t`History…`}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog
				open={open !== undefined}
				onOpenChange={(next) => !next && setOpen(undefined)}
			>
				<DialogContent className="sm:max-w-120">
					{open === "history" ? (
						<>
							<DialogHeader>
								<DialogTitle>{t`History of ${name}`}</DialogTitle>
								<DialogDescription>
									{t`Restoring a version saves its workflow as a new version, so nothing is lost.`}
								</DialogDescription>
							</DialogHeader>
							<WorkflowHistory
								project={project}
								name={name}
								currentVersionId={currentVersionId}
								onRestored={() => setOpen(undefined)}
							/>
						</>
					) : open !== undefined ? (
						<NameForm
							project={project}
							name={name}
							mode={open}
							taken={taken}
							onDone={() => setOpen(undefined)}
						/>
					) : null}
				</DialogContent>
			</Dialog>
		</>
	);
}

function NameForm({
	project,
	name,
	mode,
	taken,
	onDone,
}: {
	project: string;
	name: string;
	mode: "copy" | "rename";
	taken: readonly string[];
	onDone: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const [problem, setProblem] = useState<string>();
	const form = useForm({
		defaultValues: { name: mode === "copy" ? `${name}-copy` : name },
		onSubmit: async ({ value }) => {
			const next = value.name.trim();
			setProblem(undefined);
			try {
				if (mode === "copy") await copyWorkflow(project, name, { name: next });
				else {
					const stored = await getWorkflow(project, name);
					if (stored.workflow === null)
						throw new Error(stored.unreadable_reason ?? "unreadable");
					await saveWorkflow(
						project,
						name,
						{
							title: stored.version.title,
							description: stored.version.description,
							workflow: { ...stored.workflow, name: next },
						},
						{ headers: { "If-Match": `"${stored.version.version_id}"` } },
					);
					const drafts = useWorkflowDraft.getState();
					drafts.discard(buildDraftKey(project, name));
				}
				await queryClient.invalidateQueries({
					queryKey: getListWorkflowsQueryKey(project),
				});
				toast.add({
					title: mode === "copy" ? t`Copied to ${next}` : t`Renamed to ${next}`,
					type: "success",
				});
				onDone();
			} catch (error) {
				setProblem(
					problemOf(error)?.detail ??
						(mode === "copy"
							? t`Could not copy the workflow.`
							: t`Could not rename the workflow.`),
				);
			}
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
				<DialogTitle>
					{mode === "copy" ? t`Copy ${name}` : t`Rename ${name}`}
				</DialogTitle>
				<DialogDescription>
					{mode === "copy"
						? t`The copy starts its own history from the current version.`
						: t`The workflow keeps its history under the new name.`}
				</DialogDescription>
			</DialogHeader>
			{problem !== undefined && (
				<p
					role="alert"
					className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{problem}
				</p>
			)}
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
						<Label htmlFor="workflow-name">{t`Name`}</Label>
						<Input
							id="workflow-name"
							className="font-mono"
							value={field.state.value}
							aria-invalid={field.state.meta.errors.length > 0 || undefined}
							onChange={(event) =>
								field.handleChange(toWorkflowName(event.target.value))
							}
						/>
						{field.state.meta.errors.length > 0 && (
							<span role="alert" className="text-xs text-destructive">
								{String(field.state.meta.errors[0])}
							</span>
						)}
					</div>
				)}
			</form.Field>
			<form.Subscribe
				selector={(state) => [state.canSubmit, state.isSubmitting] as const}
			>
				{([canSubmit, submitting]) => (
					<DialogFooter>
						<Button type="button" variant="ghost" size="lg" onClick={onDone}>
							{t`Cancel`}
						</Button>
						<Button type="submit" size="lg" disabled={!canSubmit || submitting}>
							{mode === "copy" ? t`Copy` : t`Rename`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
