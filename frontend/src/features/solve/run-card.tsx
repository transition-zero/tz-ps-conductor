import type { I18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useRef } from "react";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { ReadFailed } from "@/features/networks/read-failed";
import { track } from "@/features/product-tips/track";
import { RunStatusDot } from "@/features/runs/run-status-dot";
import { RunStatusLabel } from "@/features/runs/run-status-label";
import { useAppliedFixes } from "@/features/runs/use-applied-fixes";
import { useCancelSolve } from "@/features/runs/use-cancel-solve";
import { useRunMethod } from "@/features/runs/use-run-method";
import type { useRunNextStep } from "@/features/runs/use-run-next-step";
import {
	findSolverOption,
	fullNumber,
	isInFlight,
	isPartlyConverged,
	shortId,
	valueLabelOf,
} from "@/features/runs/utils";
import { andList } from "@/features/series/list";
import { tabLinks } from "@/features/shell/tab-links";
import { CopyButton } from "@/features/solve/copy-button";
import { FailureCard } from "@/features/solve/failure-card";
import { PowerFlowConvergence } from "@/features/solve/power-flow-convergence";
import { RunOutcome } from "@/features/solve/run-outcome";
import { RunTimeline } from "@/features/solve/run-timeline";
import { SolverLog } from "@/features/solve/solver-log";
import type { ShownRun } from "@/features/solve/use-shown-run";
import { Button, buttonVariants } from "@/ui/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/empty";
import {
	ArrowRightIcon,
	CustomResults,
	PlayIcon,
	ScrollTextIcon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

const LOG_LINES = ["a", "b", "c", "d", "e", "f", "g", "h"];

function RunCardSkeleton() {
	return (
		<div className="flex flex-col gap-4">
			<Skeleton className="h-4 w-72" />
			<div className="grid gap-2 sm:grid-cols-3">
				<Skeleton className="h-11 rounded-lg" />
				<Skeleton className="h-11 rounded-lg" />
				<Skeleton className="h-11 rounded-lg" />
			</div>
			<div className="flex h-75 flex-col gap-3 rounded-lg border p-3">
				{LOG_LINES.map((key) => (
					<Skeleton key={key} className="h-3.5" />
				))}
			</div>
		</div>
	);
}

function solveParamText(value: unknown, i18n: I18n): string {
	const text = (each: unknown) =>
		typeof each === "number" ? fullNumber(each, i18n) : String(each);
	return typeof value === "object" && value !== null
		? Object.entries(value)
				.map(([key, each]) => `${key}=${text(each)}`)
				.join(", ")
		: text(value);
}

function RunCardOptions({
	run,
	project,
	name,
}: {
	run: Run;
	project: string;
	name: string;
}) {
	const { t, i18n } = useLingui();
	const method = useRunMethod(run, project, name);
	const { fixed, unapplied, pending } = useAppliedFixes(
		run,
		method,
		project,
		name,
	);
	const solver = findSolverOption(method?.options ?? []);
	const solverValue =
		solver && (run.solve_params[solver.name] ?? solver.default);
	const namesSolver = solver !== undefined && solverValue != null;
	const named = fixed.map(({ option }) => option);
	const isUnapplied = (key: string) =>
		unapplied.some((option) => option.name === key);
	const chosen = [
		...Object.entries(run.solve_params)
			.filter(
				([key]) =>
					(!namesSolver || key !== solver?.name) &&
					!named.some((option) => option.name === key),
			)
			.map(([key, value]) => [key, isUnapplied(key) ? true : value] as const),
		...unapplied
			.filter((option) => !(option.name in run.solve_params))
			.map((option) => [option.name, true] as const),
	];
	const kinds = andList(fixed.map(({ noun }) => noun));
	return (
		<div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground">
			<span>{method?.label ?? run.method}</span>
			{namesSolver && (
				<>
					<span aria-hidden>·</span>
					<span>{valueLabelOf(solver, String(solverValue))}</span>
				</>
			)}
			{pending ? (
				<>
					<span aria-hidden>·</span>
					<Skeleton className="h-4 w-48" />
				</>
			) : (
				<>
					{kinds !== "" && (
						<>
							<span aria-hidden>·</span>
							<span>
								{t({
									message: `Fix optimal ${kinds}`,
									context: "the kinds of input a run's fixes changed",
								})}
							</span>
						</>
					)}
					<span aria-hidden>·</span>
					<span>
						{chosen.length === 0
							? t`Solve options: Defaults`
							: t`Solve options:`}
					</span>
					{chosen.length > 0 && (
						<ul aria-label={t`Solve options`} className="contents">
							{chosen.map(([key, value]) => (
								<li
									key={key}
									className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-foreground tabular-nums"
								>
									<span className="text-muted-foreground">{key}</span>{" "}
									{solveParamText(value, i18n)}
								</li>
							))}
						</ul>
					)}
				</>
			)}
		</div>
	);
}

function RunCardStale() {
	const { t } = useLingui();
	return (
		<p className="flex items-center gap-2 text-sm text-warning-text">
			<TriangleAlertIcon className="size-4" />
			{t`The status could not be refreshed. It shows the last answer.`}
		</p>
	);
}

function RunCardBody({
	run,
	project,
	name,
	stale,
	step: { method, replaced, next },
}: {
	run: Run;
	project: string;
	name: string;
	stale: boolean;
	step: RunCardStep;
}) {
	const { t, i18n } = useLingui();
	const logSlot = useRef<HTMLDivElement>(null);
	const failed = run.status === "failed";
	const writes = useDraftAccess() === "writer";
	return (
		<>
			<div className="flex flex-col gap-1">
				<div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
					<h2 id="run-card-title" className="font-semibold">
						{t`Run`}
					</h2>
					<span className="flex items-center gap-1.5 text-sm font-medium text-foreground-secondary">
						<RunStatusDot status={run.status} partly={isPartlyConverged(run)} />
						<span id="run-card-status">
							<RunStatusLabel run={run} />
						</span>
					</span>
					<span className="ms-auto flex items-center gap-1 text-sm text-muted-foreground tabular-nums">
						<span title={run.id}>{shortId(run.id)}</span>
						<CopyButton text={run.id} label={t`Copy the run id`} />
					</span>
					{isInFlight(run) ? (
						<Button
							variant="outline"
							size="sm"
							disabled={!writes}
							onClick={() =>
								useCancelSolve.getState().open({ project, name, runId: run.id })
							}
						>
							{t`Cancel solve`}
						</Button>
					) : next?.kind === "open" ? (
						<Link
							{...tabLinks(project, name, next.versionId).overview}
							className={buttonVariants({ variant: "outline" })}
						>
							{next.number === undefined
								? t`Open the version it wrote`
								: t`Open v${i18n.number(next.number)}`}
							<ArrowRightIcon aria-hidden />
						</Link>
					) : next !== undefined ? (
						<Link
							{...tabLinks(project, name, next.versionId).visualisation}
							className={buttonVariants({ variant: "outline" })}
						>
							<CustomResults />
							{t`View visualisations`}
						</Link>
					) : failed ? (
						<Button
							variant="outline"
							onClick={() => {
								track("panel_toggled", {
									panel: "solve_log",
									open: "yes",
									from: "view_log",
									run_status: "failed",
								});
								logSlot.current?.scrollIntoView({
									behavior: "smooth",
									block: "center",
								});
							}}
						>
							<ScrollTextIcon />
							{t`View log`}
						</Button>
					) : null}
				</div>
				<RunCardOptions run={run} project={project} name={name} />
			</div>
			{stale && <RunCardStale />}
			<PowerFlowConvergence run={run} project={project} name={name} />
			{run.status === "succeeded" && (
				<RunOutcome
					run={run}
					project={project}
					name={name}
					replaced={replaced}
					method={method}
				/>
			)}
			<RunTimeline run={run} />
			<SolverLog key={run.id} run={run} ref={logSlot} />
		</>
	);
}

export type RunCardStep = ReturnType<typeof useRunNextStep>;

export function RunCard({
	project,
	name,
	step,
	shown: { run, read, none, named },
}: {
	project: string;
	name: string;
	step: RunCardStep;
	shown: ShownRun;
}) {
	const { t } = useLingui();
	const title = (
		<h2 id="run-card-title" className="flex min-h-8 items-center font-semibold">
			{t`Run`}
		</h2>
	);
	if (none)
		return (
			<section
				aria-label={t`Run`}
				className="flex flex-col gap-4 rounded-xl border border-transparent bg-card px-4 py-16"
			>
				{read.isRefetchError && <RunCardStale />}
				<Empty className="p-0">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<PlayIcon />
						</EmptyMedia>
						<EmptyTitle>{t`No runs yet`}</EmptyTitle>
						<EmptyDescription>
							{t`Configure the solver and press Solve.`}
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			</section>
		);
	return (
		<div className="flex flex-col gap-6">
			<section
				aria-labelledby="run-card-title"
				aria-describedby={run === undefined ? undefined : "run-card-status"}
				aria-busy={read.isPending || undefined}
				className="flex flex-col gap-4 rounded-xl border bg-card px-4 pt-3.5 pb-4"
			>
				{run !== undefined ? (
					<RunCardBody
						run={run}
						project={project}
						name={name}
						stale={read.isRefetchError}
						step={step}
					/>
				) : read.isError ? (
					<>
						{title}
						<ReadFailed
							title={
								named
									? t`Could not read the run.`
									: t`Could not read the latest run.`
							}
							error={read.error}
							onRetry={() => void read.refetch()}
						/>
					</>
				) : (
					<>
						{title}
						<RunCardSkeleton />
					</>
				)}
			</section>
			{run?.status === "failed" && <FailureCard run={run} />}
		</div>
	);
}
