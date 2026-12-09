import { useLingui } from "@lingui/react/macro";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useRef } from "react";
import {
	type Post,
	SolveForm,
	SolveFormSkeleton,
} from "@/features/runs/solve-form";
import { useRunNextStep } from "@/features/runs/use-run-next-step";
import { useSolveGate } from "@/features/runs/use-solve-gate";
import { EarlierRun } from "@/features/solve/earlier-run";
import { RunCard } from "@/features/solve/run-card";
import { useShownRun } from "@/features/solve/use-shown-run";

// The pending page takes no edit: the loaded page replaces it with a form of its own.
export function SolvePage({
	project,
	name,
	runId,
	pending = false,
}: {
	project: string;
	name: string;
	runId?: string;
	pending?: boolean;
}) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const router = useRouter();
	const post = useRef<Post>({ key: crypto.randomUUID() });
	const { count, drafted, stale, unsavable, openSave } = useSolveGate(
		project,
		name,
	);
	const shown = useShownRun(project, name, runId, pending);
	const { run, latest } = shown;
	const step = useRunNextStep(run, project, name);
	return (
		<div className="mx-auto flex w-full max-w-310 flex-col gap-6 px-4 pt-8 pb-28">
			<h1 className="font-heading text-title font-semibold">{t`Solve`}</h1>
			<div className="flex flex-col items-start gap-6 lg:flex-row">
				<section
					aria-labelledby="solver-panel-title"
					className="flex w-full shrink-0 flex-col gap-3 rounded-xl border border-transparent bg-card px-4 pt-3.5 pb-4 lg:w-100"
				>
					<h2 id="solver-panel-title" className="font-semibold">
						{t`Solver`}
					</h2>
					{pending ? (
						<SolveFormSkeleton />
					) : (
						<SolveForm
							project={project}
							name={name}
							post={post.current}
							secondary={step.next !== undefined}
							onStarted={
								runId === undefined
									? undefined
									: () => {
											const solve = {
												to: "/projects/$project/networks/$name/solve",
												params: { project, name },
											} as const;
											// Where the user is going, though that tab may still be loading.
											const going = router.latestLocation;
											if (
												going.pathname ===
													router.buildLocation(solve).pathname &&
												going.search.run === runId
											)
												void navigate(solve);
										}
							}
							onPage={{
								draft:
									drafted || stale ? { count, stale, unsavable } : undefined,
								saveAndSolve: (chosen) => openSave(true, chosen),
							}}
						/>
					)}
				</section>
				<div className="flex w-full min-w-0 flex-1 flex-col gap-3.5">
					{run !== undefined &&
						latest !== undefined &&
						run.id !== latest.id && (
							<EarlierRun
								project={project}
								name={name}
								run={run}
								latest={latest}
							/>
						)}
					<RunCard project={project} name={name} step={step} shown={shown} />
				</div>
			</div>
		</div>
	);
}
