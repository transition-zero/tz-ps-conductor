import {
	keepPreviousData,
	type QueryClient,
	useQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { RunLink, runFacts } from "#/features/networks/latest-run";
import { projectLabel } from "#/features/projects/reserved-project";
import { formatCount } from "#/lib/format-number";
import { shortId } from "#/lib/short-id";
import type { Run } from "#/sdk/generated/model/run";
import { getListRunsQueryOptions } from "#/sdk/generated/runs/runs";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { runComparisonSearch } from "./run-comparison";
import { formatObjective } from "./run-format";
import { RunPill } from "./run-status";

const PAGE_SIZE = 50;
const MAX_COMPARED = 10;

function runsQueryOptions(offset: number) {
	return {
		...getListRunsQueryOptions({ limit: PAGE_SIZE, offset }),
		placeholderData: keepPreviousData,
	};
}

export function loadRunsPage(queryClient: QueryClient) {
	void queryClient.prefetchQuery(runsQueryOptions(0));
}

export function RunsPage() {
	const navigate = useNavigate();
	const [offset, setOffset] = useState(0);
	const [chosen, setChosen] = useState<readonly Run[]>([]);
	const runs = useQuery(runsQueryOptions(offset));
	const page = runs.data;
	const isChosen = (run: Run) => chosen.some(({ id }) => id === run.id);
	const toggle = (run: Run, checked: boolean) =>
		setChosen((held) =>
			checked ? [...held, run] : held.filter(({ id }) => id !== run.id),
		);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading className="grow">
					<PageHeaderTitle>Runs</PageHeaderTitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					{chosen.length > 0 && (
						<span className="text-muted-foreground text-sm">
							{formatCount(chosen.length)} chosen
						</span>
					)}
					<Button
						disabled={chosen.length < 2}
						onClick={() =>
							void navigate({
								to: "/runs/compare",
								search: runComparisonSearch(chosen.map(({ id }) => id)),
							})
						}
					>
						Compare
					</Button>
				</PageHeaderActions>
			</PageHeader>
			{runs.isError ? (
				<p className="text-muted-foreground text-sm">
					The runs could not be read.
				</p>
			) : (
				page !== undefined && (
					<>
						<div className="overflow-auto rounded-xl bg-card ring-1 ring-foreground/10">
							<table
								aria-label="Runs"
								className="w-full whitespace-nowrap text-sm"
							>
								<thead className="text-muted-foreground text-xs">
									<tr>
										<th scope="col" className="w-0 px-3 py-2">
											<span className="sr-only">Choose</span>
										</th>
										{[
											"Status",
											"Network",
											"Project",
											"When",
											"Objective",
											"",
										].map((heading) => (
											<th
												key={heading}
												scope="col"
												className="px-3 py-2 text-start font-normal uppercase tracking-wide"
											>
												{heading}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{page.items.map((run) => (
										<tr key={run.id} className="border-t">
											<td className="px-3 py-1.5">
												{run.status === "succeeded" && (
													<Checkbox
														aria-label={`Choose run ${shortId(run.id)}`}
														checked={isChosen(run)}
														disabled={
															!isChosen(run) && chosen.length >= MAX_COMPARED
														}
														onCheckedChange={(checked) =>
															toggle(run, checked === true)
														}
													/>
												)}
											</td>
											<td className="px-3 py-1.5">
												<RunPill run={run} />
											</td>
											<td className="px-3 py-1.5 font-mono">
												{run.network == null ? (
													shortId(run.id)
												) : (
													<Link
														to="/projects/$project/networks/$name"
														params={{
															project: run.network.project,
															name: run.network.name,
														}}
														className="text-link"
													>
														{run.network.name}
													</Link>
												)}
											</td>
											<td className="px-3 py-1.5">
												{run.network == null
													? "—"
													: projectLabel(run.network.project)}
											</td>
											<td className="px-3 py-1.5 text-muted-foreground">
												{runFacts(run)}
											</td>
											<td className="px-3 py-1.5 tabular-nums">
												{run.objective == null
													? "—"
													: formatObjective(run.objective)}
											</td>
											<td className="px-3 py-1.5 text-end">
												<RunLink run={run} />
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
						{page.total > PAGE_SIZE && (
							<div className="flex items-center justify-end gap-2 text-sm">
								<span className="text-muted-foreground">
									{formatCount(offset + 1)}–
									{formatCount(Math.min(offset + PAGE_SIZE, page.total))} of{" "}
									{formatCount(page.total)}
								</span>
								<Button
									variant="outline"
									size="sm"
									disabled={offset === 0}
									onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
								>
									Newer
								</Button>
								<Button
									variant="outline"
									size="sm"
									disabled={offset + PAGE_SIZE >= page.total}
									onClick={() => setOffset(offset + PAGE_SIZE)}
								>
									Older
								</Button>
							</div>
						)}
					</>
				)
			)}
		</PageBody>
	);
}
