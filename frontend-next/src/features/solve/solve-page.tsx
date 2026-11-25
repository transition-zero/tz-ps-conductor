import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import {
	type Post,
	SolveForm,
	SolveFormSkeleton,
} from "@/features/runs/solve-form";
import { useRunNextStep } from "@/features/runs/use-run-next-step";
import { useSolveGate } from "@/features/runs/use-solve-gate";
import { liveOrLatest, recentRunsQueryOptions } from "@/features/runs/utils";
import { RunCard } from "@/features/solve/run-card";

// The pending page takes no edit: the loaded page replaces it with a form of its own.
export function SolvePage({
	project,
	name,
	pending = false,
}: {
	project: string;
	name: string;
	pending?: boolean;
}) {
	const { t } = useLingui();
	const post = useRef<Post>({ key: crypto.randomUUID() });
	const { drafted, stale, openSave } = useSolveGate(project, name);
	const run = liveOrLatest(
		useQuery(recentRunsQueryOptions(project, name)).data?.items,
	);
	const step = useRunNextStep(run, project, name);
	return (
		<div className="mx-auto flex w-full max-w-310 flex-col gap-6 px-4 pt-8 pb-28">
			<h1 className="font-heading text-2xl font-semibold">{t`Solve`}</h1>
			<div className="flex flex-col items-start gap-6 lg:flex-row">
				<section
					aria-labelledby="solver-panel-title"
					className="flex w-full shrink-0 flex-col gap-3 rounded-xl border bg-card px-4 pt-3.5 pb-4 lg:w-100"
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
							onPage={{
								divert: () => {
									if (!drafted && !stale) return false;
									openSave(true);
									return true;
								},
							}}
						/>
					)}
				</section>
				<div className="w-full min-w-0 flex-1">
					<RunCard project={project} name={name} step={step} />
				</div>
			</div>
		</div>
	);
}
