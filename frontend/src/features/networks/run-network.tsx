import { PlayIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import {
	type DraftDialog,
	DraftDialogs,
} from "#/features/components/draft-dialogs";
import { typeMaps } from "#/features/components/type-label";
import { useDraft } from "#/features/components/use-draft";
import { readProblem, toastProblem } from "#/features/forms/problem";
import { isInFlight } from "#/features/runs/run-format";
import { findVersion, versionLabel } from "#/features/versions/version-label";
import type { Network } from "#/sdk/generated/model/network";
import type { Run } from "#/sdk/generated/model/run";
import { getListNetworkVersionsQueryOptions } from "#/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
import { createRun, useCreateRun } from "#/sdk/generated/runs/runs";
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
	// a run it may have queued.
	const idempotencyKey = useRef<string>(undefined);
	const posted = useRef(false);
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(network.framework),
		enabled: draft !== undefined,
	});
	const versions = useQuery(
		getListNetworkVersionsQueryOptions(project, network.name),
	);
	useEffect(() => {
		if (draft === undefined) {
			setOpen((dialog) => (dialog === "confirm" ? dialog : undefined));
		}
	}, [draft]);
	const create = useCreateRun({
		mutation: {
			mutationFn: ({ project, name }) =>
				createRun(project, name, {
					headers: { "Idempotency-Key": idempotencyKey.current ?? "" },
				}),
		},
	});

	const start = async () => {
		if (posted.current) {
			return;
		}
		posted.current = true;
		try {
			const run = await create.mutateAsync({ project, name: network.name });
			idempotencyKey.current = undefined;
			onStarted(run);
		} catch (error) {
			const problem = readProblem(error);
			if (problem !== undefined && problem.status < 500) {
				idempotencyKey.current = undefined;
			}
			void queryClient.invalidateQueries({
				queryKey: latestRunQueryOptions(project, network.name).queryKey,
			});
			toastProblem(error, "Could not start the run.");
		}
	};

	const openWith = (dialog: "confirm" | DraftDialog) => {
		idempotencyKey.current ??= crypto.randomUUID();
		posted.current = false;
		setOpen(dialog);
	};

	const current = findVersion(versions.data?.items, network.version_id);
	const { names: typeNames, tokens } = typeMaps(types.data?.items ?? []);

	return (
		<>
			{compact ? (
				isInFlight(latest) ? (
					<span
						role="img"
						aria-label={`Status: ${latest?.status}`}
						title={`Status: ${latest?.status}`}
						className="size-2 shrink-0 rounded-full bg-primary motion-safe:animate-pulse"
					/>
				) : (
					<Button
						variant="ghost"
						size="icon-xs"
						className="group/play"
						aria-label={`${draft === undefined ? "Run" : "Save and run"} ${network.name}`}
						title={draft === undefined ? "Run…" : "Save and run…"}
						disabled={draft !== undefined && types.data === undefined}
						onClick={() =>
							openWith(
								draft === undefined
									? "confirm"
									: draft.baseVersion === network.version_id
										? "save"
										: "rebase",
							)
						}
					>
						<PlayIcon
							weight="fill"
							className="size-3 text-muted-foreground group-hover/play:text-foreground"
						/>
					</Button>
				)
			) : isInFlight(latest) ? (
				<Button size="lg" disabled>
					Running…
				</Button>
			) : draft === undefined ? (
				<Button
					size="lg"
					disabled={network.status === "succeeded"}
					title={
						network.status === "succeeded"
							? "This version is already solved."
							: undefined
					}
					onClick={() => openWith("confirm")}
				>
					<PlayIcon weight="fill" />
					Run…
				</Button>
			) : (
				<Button
					size="lg"
					disabled={types.data === undefined}
					onClick={() =>
						openWith(
							draft.baseVersion === network.version_id ? "save" : "rebase",
						)
					}
				>
					<PlayIcon weight="fill" />
					Save and run…
				</Button>
			)}
			{draft !== undefined && types.data !== undefined && (
				<DraftDialogs
					project={project}
					network={network.name}
					framework={network.framework}
					draft={draft}
					typeNames={typeNames}
					tokens={tokens}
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
					run={start}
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
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Run {network.name}?</AlertDialogTitle>
						<AlertDialogDescription>
							{current === undefined
								? `This solves the current version of ${network.name}.`
								: `This solves ${versionLabel(current)}, the current version of ${network.name}.`}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={create.isPending}>
							Cancel
						</AlertDialogCancel>
						<Button
							disabled={create.isPending}
							onClick={async () => {
								await start();
								setOpen(undefined);
							}}
						>
							Run
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}
