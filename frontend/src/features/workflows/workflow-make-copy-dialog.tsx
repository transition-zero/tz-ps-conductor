import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	type ParsedLocation,
	useNavigate,
	useRouter,
} from "@tanstack/react-router";
import { ApiError } from "@tz-ps-conductor/sdk/client";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import {
	getListWorkflowsQueryKey,
	getListWorkflowsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import { copyWorkflow } from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useEffect, useMemo, useState } from "react";
import { FloatingField } from "@/features/forms/floating-field";
import {
	type CopySource,
	useMakeWorkflowCopy,
} from "@/features/workflows/use-make-workflow-copy";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import {
	draftNames,
	inOrder,
	storedWorkflowNames,
	storedWorkflowQueryOptions,
	suggestCopyName,
	workflowNameProblem,
} from "@/features/workflows/utils";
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
import { toast } from "@/ui/toast";

const NAME_REFUSALS: ReadonlySet<string> = new Set([
	"/problems/workflow-exists",
	"/problems/validation-failed",
]);

export function WorkflowMakeCopyDialog() {
	const source = useMakeWorkflowCopy((state) => state.source);
	const close = useMakeWorkflowCopy((state) => state.close);
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={source !== null}
			onOpenChange={(open) => {
				if (!open && !submitting) close();
			}}
		>
			<DialogContent showCloseButton={!submitting}>
				{source !== null && (
					<WorkflowMakeCopyForm
						key={JSON.stringify(source)}
						source={source}
						onSubmittingChange={setSubmitting}
						onDone={close}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

// The page, not its selection: a step picked while the drafts wait is still the page.
const pageOf = ({ pathname, search }: ParsedLocation) =>
	JSON.stringify([pathname, (search as { draft?: boolean }).draft === true]);

function WorkflowMakeCopyForm({
	source,
	onSubmittingChange,
	onDone,
}: {
	source: CopySource;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const router = useRouter();
	const { project, name, versionId } = source;
	const [refusal, setRefusal] = useState<string>();
	const [problem, setProblem] = useState<string>();
	const drafts = useWorkflowDrafts((state) => state.drafts);
	const workflows = useQuery(getListWorkflowsQueryOptions(project));
	const taken = useMemo(
		() =>
			new Set([
				...storedWorkflowNames(workflows.data?.items ?? []),
				...draftNames(drafts, project),
				name,
			]),
		[workflows.data, drafts, project, name],
	);
	const copy = useMutation({
		mutationFn: ({ to, ifMatch }: { to: string; ifMatch?: string }) =>
			inOrder(() =>
				copyWorkflow(
					project,
					name,
					{
						name: to,
						...(versionId !== undefined && { version_id: versionId }),
					},
					ifMatch === undefined
						? undefined
						: { headers: { "If-Match": `"${ifMatch}"` } },
				),
			),
	});

	const readHead = async () => {
		const options = storedWorkflowQueryOptions(project, name);
		return (
			queryClient.getQueryData<StoredWorkflow>(options.queryKey) ??
			(await queryClient.fetchQuery({ ...options, staleTime: "static" }))
		);
	};

	const readNewer = async () => {
		const options = storedWorkflowQueryOptions(project, name);
		await queryClient.cancelQueries({
			queryKey: options.queryKey,
			exact: true,
		});
		await queryClient
			.fetchQuery({ ...options, staleTime: 0 })
			.catch(() => undefined);
	};

	const send = async (to: string) => {
		try {
			const ifMatch =
				versionId === undefined
					? (await readHead()).version.version_id
					: undefined;
			return await copy.mutateAsync({ to, ifMatch });
		} catch (error) {
			const refused = problemOf(error);
			if (
				(error instanceof ApiError && error.status === 412) ||
				refused?.type === "/problems/precondition-failed"
			) {
				await readNewer();
				setProblem(
					t`Someone saved a newer version since you opened this. Make the copy again to copy it.`,
				);
			} else if (
				refused?.detail !== undefined &&
				refused.type !== undefined &&
				NAME_REFUSALS.has(refused.type)
			)
				setRefusal(refused.detail);
			else
				setProblem(refused?.detail ?? t`Could not make the copy. Try again.`);
			return undefined;
		}
	};

	const form = useForm({
		defaultValues: { name: "" },
		onSubmit: async ({ value }) => {
			const to = value.name.trim();
			const madeFrom = pageOf(router.latestLocation);
			setRefusal(undefined);
			setProblem(undefined);
			const named = workflowNameProblem(to, taken);
			if (named !== undefined) {
				setRefusal(named);
				return;
			}
			onSubmittingChange(true);
			let made: StoredWorkflow | undefined;
			try {
				made = await send(to);
			} finally {
				onSubmittingChange(false);
			}
			if (made === undefined) return;
			queryClient.setQueryData(
				storedWorkflowQueryOptions(project, made.name).queryKey,
				made,
			);
			void queryClient.invalidateQueries({
				queryKey: getListWorkflowsQueryKey(project),
			});
			toast.add({ title: t`Copy saved`, type: "success" });
			onDone();
			// The original's changes stay in this browser, so leaving them need not ask,
			// unless the browser would not keep them.
			const isKept = await useWorkflowDrafts
				.getState()
				.flush()
				.catch(() => false);
			if (pageOf(router.latestLocation) !== madeFrom) return;
			void navigate({
				to: "/projects/$project/workflows/$workflow",
				params: { project, workflow: made.name },
				ignoreBlocker: isKept,
			});
		},
	});

	const suggestion = workflows.data ? suggestCopyName(name, taken) : "";
	useEffect(() => {
		if (!form.getFieldMeta("name")?.isDirty && suggestion !== "")
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
	}, [form, suggestion]);

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (!form.state.isSubmitting && form.state.values.name.trim() !== "")
					void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>{t`Make a copy of ${name}`}</DialogTitle>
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
						htmlFor="workflow-copy-name"
						label={t`Name`}
						invalid={refusal !== undefined}
						below={
							refusal !== undefined && (
								<p
									id="workflow-copy-name-error"
									role="alert"
									className="text-xs text-destructive"
								>
									{refusal}
								</p>
							)
						}
					>
						<Input
							id="workflow-copy-name"
							className="h-11.5 rounded-lg px-3"
							required
							value={field.state.value}
							aria-invalid={refusal !== undefined}
							aria-describedby={
								refusal !== undefined ? "workflow-copy-name-error" : undefined
							}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setRefusal(undefined);
								setProblem(undefined);
								field.handleChange(event.target.value);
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
							{submitting ? t`Making a copy…` : t`Make a copy`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
