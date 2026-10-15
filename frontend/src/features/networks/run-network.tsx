import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { capabilitiesQueryOptions } from "#/features/capabilities/capabilities";
import {
	type DraftDialog,
	DraftDialogs,
} from "#/features/components/draft-dialogs";
import { typeMaps } from "#/features/components/type-label";
import { useDraft } from "#/features/components/use-draft";
import { useAppForm } from "#/features/forms/app-form";
import {
	type ProblemMapping,
	readProblem,
	toastProblem,
} from "#/features/forms/problem";
import { useRefusal } from "#/features/forms/refusal";
import { isInFlight } from "#/features/runs/run-format";
import {
	choiceProblems,
	isMainOption,
	optionLabel,
	type SolveChoice,
	solveParams,
	solveRefusal,
} from "#/features/runs/solve-options";
import { SolveOptionsFields } from "#/features/runs/solve-options-fields";
import { findVersion, versionLabel } from "#/features/versions/version-label";
import type { Network } from "#/sdk/generated/model/network";
import type { Run } from "#/sdk/generated/model/run";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import {
	getListFrameworkComponentTypesQueryOptions,
	getListFrameworkSolveOptionsQueryOptions,
} from "#/sdk/generated/registry/registry";
import { createRun, useCreateRun } from "#/sdk/generated/runs/runs";
import { Alert } from "#/ui/components/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Button } from "#/ui/components/button";
import { latestRunQueryOptions } from "./latest-run";
import { RunTrigger } from "./run-trigger";

export function RunNetworkButton({
	project,
	network,
	latest,
	onStarted,
	compact = false,
}: {
	project: string;
	network: Network;
	latest: Run | undefined;
	onStarted: (run: Run) => void;
	// A play icon alone, for a row in the tree.
	compact?: boolean;
}) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const draft = useDraft(project, network.name);
	const [open, setOpen] = useState<"confirm" | DraftDialog>();
	// One post per confirmation: a second click can land before the dialog closes,
	// even after the first post has returned. The key outlives a post that got no
	// answer (a timeout or a 5xx), so a retry reuses it and the server de-duplicates
	// a run it may have queued. A retry with a different choice gets a new key, since the
	// server answers 409 to a reused key with a different body.
	const idempotencyKey = useRef<string>(undefined);
	const keyedBody = useRef<string>(undefined);
	const posted = useRef(false);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(network.framework),
		enabled: draft !== undefined,
	});
	const versions = useQuery(
		getListNetworkVersionsQueryOptions(project, network.name),
	);
	const capabilities = useQuery(capabilitiesQueryOptions());
	const keepsHistory =
		capabilities.data?.network_history.is_available !== false;
	const solveOptions = useQuery({
		...getListFrameworkSolveOptionsQueryOptions(network.framework),
		enabled: open !== undefined,
	});
	const options = solveOptions.data?.items;
	const form = useAppForm({ defaultValues: { solve: {} as SolveChoice } });
	const { refusal, reset, show, clear } = useRefusal<string>();
	const [advanced, setAdvanced] = useState(false);
	useEffect(() => {
		if (draft === undefined) {
			setOpen((dialog) => (dialog === "confirm" ? dialog : undefined));
		}
	}, [draft]);
	const create = useCreateRun({
		mutation: {
			mutationFn: ({ project, name, data }) =>
				createRun(project, name, data, {
					headers: { "Idempotency-Key": idempotencyKey.current ?? "" },
				}),
		},
	});

	const showRefusal = (mapping: ProblemMapping<string>) => {
		show(mapping);
		const advancedField = options?.some(
			(option) =>
				!isMainOption(option) && mapping.fields[option.name] !== undefined,
		);
		if (advancedField) {
			setAdvanced(true);
		}
	};

	const checkChoice = () => {
		const problems = choiceProblems(options ?? [], form.state.values.solve);
		if (Object.keys(problems).length === 0) {
			return true;
		}
		showRefusal({ fields: problems });
		return false;
	};

	// Resolves to whether the dialog may close: a refused solve option keeps it open
	// for the person to fix, unless the refusal cannot be shown there.
	const start = async ({ keepOpen }: { keepOpen: boolean }) => {
		if (posted.current) {
			return true;
		}
		posted.current = true;
		const solve_params =
			options === undefined
				? undefined
				: solveParams(options, form.state.values.solve);
		const body = JSON.stringify(solve_params ?? null);
		if (keyedBody.current !== undefined && keyedBody.current !== body) {
			idempotencyKey.current = crypto.randomUUID();
		}
		keyedBody.current = body;
		try {
			const run = await create.mutateAsync({
				project,
				name: network.name,
				data: solve_params === undefined ? undefined : { solve_params },
			});
			idempotencyKey.current = undefined;
			keyedBody.current = undefined;
			onStarted(run);
			return true;
		} catch (error) {
			const problem = readProblem(error);
			if (problem !== undefined && problem.status < 500) {
				idempotencyKey.current = undefined;
				keyedBody.current = undefined;
			}
			void queryClient.invalidateQueries({
				queryKey: latestRunQueryOptions(project, network.name).queryKey,
			});
			const refused =
				options === undefined ? undefined : solveRefusal(error, options);
			if (refused === undefined) {
				toastProblem(error, "Could not start the run.");
				return true;
			}
			if (keepOpen) {
				idempotencyKey.current ??= crypto.randomUUID();
				posted.current = false;
				showRefusal(refused);
				return false;
			}
			toast.error(
				[
					refused.form,
					...Object.entries(refused.fields).map(
						([name, message]) => `${optionLabel(name)}: ${message}`,
					),
				]
					.filter((line) => line !== undefined)
					.join("; "),
			);
			return true;
		}
	};

	const openWith = (dialog: "confirm" | DraftDialog) => {
		idempotencyKey.current ??= crypto.randomUUID();
		posted.current = false;
		form.reset();
		reset();
		setAdvanced(false);
		setOpen(dialog);
	};

	const fields = (
		<SolveOptionsFields
			form={form}
			fields="solve"
			options={options}
			failed={solveOptions.isError}
			refusals={refusal.fields}
			advanced={advanced}
			disabled={create.isPending}
			onAdvancedChange={setAdvanced}
			onEdit={clear}
		/>
	);

	const next =
		draft === undefined
			? "confirm"
			: draft.baseVersion === network.version_id
				? "save"
				: "rebase";
	const current = keepsHistory
		? findVersion(versions.data?.items, network.version_id)
		: undefined;
	const maps = typeMaps(types.data?.items ?? []);

	return (
		<>
			<RunTrigger
				network={network}
				inFlight={isInFlight(latest) ? latest?.status : undefined}
				next={next}
				typesLoaded={types.data !== undefined}
				compact={compact}
				onClick={() => openWith(next)}
			/>
			{draft !== undefined && types.data !== undefined && (
				<DraftDialogs
					project={project}
					network={network.name}
					framework={network.framework}
					draft={draft}
					types={maps}
					open={open === "confirm" ? undefined : open}
					onOpenChange={setOpen}
					onRefused={() => {}}
					onGoTo={(refusal) =>
						void navigate({
							to: "/projects/$project/networks/$name/components/$type",
							params: {
								project,
								name: network.name,
								type: refusal.entry.type,
							},
						})
					}
					run={async () => {
						await start({ keepOpen: false });
					}}
					runOptions={{ fields, check: checkChoice }}
				/>
			)}
			<AlertDialog
				open={open === "confirm"}
				onOpenChange={(next) => {
					if (!next && !create.isPending) {
						setOpen(undefined);
					}
				}}
			>
				<AlertDialogContent className="data-[size=default]:sm:max-w-lg">
					<form
						noValidate
						className="contents"
						onSubmit={async (event) => {
							event.preventDefault();
							if (!checkChoice()) {
								return;
							}
							if (await start({ keepOpen: true })) {
								setOpen(undefined);
							}
						}}
					>
						<AlertDialogHeader>
							<AlertDialogTitle>Run {network.name}?</AlertDialogTitle>
							<AlertDialogDescription>
								{current === undefined
									? `This solves the current version of ${network.name}.`
									: `This solves ${versionLabel(current, keepsHistory)}, the current version of ${network.name}.`}
							</AlertDialogDescription>
						</AlertDialogHeader>
						{refusal.form !== undefined && (
							<Alert variant="destructive">
								<p>{refusal.form}</p>
							</Alert>
						)}
						{fields}
						<AlertDialogFooter>
							<AlertDialogCancel disabled={create.isPending}>
								Cancel
							</AlertDialogCancel>
							<Button type="submit" disabled={create.isPending}>
								Run
							</Button>
						</AlertDialogFooter>
					</form>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
