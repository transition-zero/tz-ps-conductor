import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { readProblem } from "#/features/projects/problem";
import { projectLabel } from "#/features/projects/reserved-project";
import type { MissingRecord } from "#/features/shell/shell-not-found";
import { getGetRunSuspenseQueryOptions } from "#/sdk/generated/runs/runs";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";

export async function loadRunPage(
	queryClient: QueryClient,
	id: string,
): Promise<void> {
	try {
		await queryClient.ensureQueryData(getGetRunSuspenseQueryOptions(id));
	} catch (error) {
		if (readProblem(error)?.status === 404) {
			throw notFound({
				data: { kind: "run", name: id } satisfies MissingRecord,
			});
		}
		throw error;
	}
}

export function RunPage({ id }: { id: string }) {
	const { data: run } = useSuspenseQuery(getGetRunSuspenseQueryOptions(id));
	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>Run {run.id}</PageHeaderTitle>
					<PageHeaderSubtitle className="flex items-center gap-2">
						<span className="capitalize">{run.status}</span>
						{run.network != null && (
							<>
								<span aria-hidden>·</span>
								<Link
									to="/projects/$project/networks/$name"
									params={{
										project: run.network.project,
										name: run.network.name,
									}}
									className="underline-offset-4 hover:underline"
								>
									{projectLabel(run.network.project)} / {run.network.name}
								</Link>
							</>
						)}
					</PageHeaderSubtitle>
				</PageHeaderHeading>
			</PageHeader>
		</PageBody>
	);
}
