import {
	type QueryClient,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import type { StoredWorkflowVersion } from "@tz-ps-conductor/sdk/generated/model/storedWorkflowVersion";
import {
	getListWorkflowVersionsQueryKey,
	getWorkflow,
	listWorkflowVersions,
	useListWorkflowVersions,
	useRestoreWorkflowVersion,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import { useState } from "react";
import { readProblem } from "#/features/forms/problem";
import { formatMoment } from "#/features/runs/run-format";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { fetchFresh } from "#/lib/fetch-fresh";
import { plural } from "#/lib/format-number";
import { Alert, AlertDescription } from "#/ui/components/alert";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { storedWorkflowQueryOptions } from "./stored-workflow";

const EXPLAINS =
	"Every save of this workflow, newest first. A restore writes the version's code as a new version on top of the current one, so nothing is lost.";
const NO_VERSION = "This workflow has no version yet.";
const REFUSED = "The version could not be restored.";
const CURRENT = "Current";
const CODE_FAILED = "The code of this version could not be read.";
const VERSION_LIST = "Versions";

export async function loadWorkflowVersionsPage(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	try {
		await fetchFresh(
			queryClient,
			getListWorkflowVersionsQueryKey(project, name),
			() => listWorkflowVersions(project, name),
		);
	} catch (error) {
		throw notFoundFrom(error, { project, workflow: name });
	}
}

export function WorkflowVersionsPage({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const stored = useQuery(storedWorkflowQueryOptions(project, name));
	const currentVersionId = stored.data?.version.version_id;
	const { data } = useListWorkflowVersions(project, name);
	const restore = useRestoreWorkflowVersion({
		request: { headers: { "If-Match": `"${currentVersionId ?? ""}"` } },
	});
	const held = [...(data?.items ?? [])].reverse();
	const settle = async (restored: StoredWorkflow) => {
		queryClient.setQueryData(
			storedWorkflowQueryOptions(project, restored.name).queryKey,
			restored,
		);
		await queryClient.invalidateQueries({
			queryKey: getListWorkflowVersionsQueryKey(project, name),
		});
		await navigate({
			to: "/projects/$project/workflows/$name",
			params: { project, name },
		});
	};
	return (
		<>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{name}</PageHeaderTitle>
					<PageHeaderSubtitle>
						{plural(held.length, "version")}
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<Button
						variant="outline"
						nativeButton={false}
						render={
							<Link
								to="/projects/$project/workflows/$name"
								params={{ project, name }}
							/>
						}
					>
						Back to the editor
					</Button>
				</PageHeaderActions>
			</PageHeader>
			<PageBody>
				<p className="text-muted-foreground text-sm">{EXPLAINS}</p>
				{restore.isError && (
					<Alert variant="destructive">
						<AlertDescription>{readRefusal(restore.error)}</AlertDescription>
					</Alert>
				)}
				{held.length === 0 ? (
					<p className="text-muted-foreground text-sm">{NO_VERSION}</p>
				) : (
					<ul aria-label={VERSION_LIST} className="flex flex-col gap-2">
						{held.map((version) => (
							<li key={version.version_id}>
								<VersionRow
									project={project}
									name={name}
									version={version}
									isCurrent={version.version_id === currentVersionId}
									isPending={restore.isPending}
									onRestore={() =>
										void restore
											.mutateAsync({
												project,
												name,
												versionId: version.version_id,
												data: {},
											})
											.then(settle)
											.catch(() => undefined)
									}
								/>
							</li>
						))}
					</ul>
				)}
			</PageBody>
		</>
	);
}

function VersionRow({
	project,
	name,
	version,
	isCurrent,
	isPending,
	onRestore,
}: {
	project: string;
	name: string;
	version: StoredWorkflowVersion;
	isCurrent: boolean;
	isPending: boolean;
	onRestore: () => void;
}) {
	const [isOpen, setOpen] = useState(false);
	return (
		<div className="flex flex-col gap-2 rounded-md border p-3">
			<div className="flex items-center justify-between gap-3">
				<div className="flex min-w-0 flex-col">
					<p className="truncate font-medium text-sm">
						{version.version_number}. {version.title}
					</p>
					<p className="text-muted-foreground text-xs">
						{formatMoment(version.created_at)}
						{version.restored_from !== null && ", restored from an earlier one"}
					</p>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{isCurrent && <Badge variant="outline">{CURRENT}</Badge>}
					<Button
						variant="ghost"
						size="sm"
						aria-expanded={isOpen}
						onClick={() => setOpen(!isOpen)}
					>
						{isOpen ? "Hide the code" : "Show the code"}
					</Button>
					{!isCurrent && (
						<Button
							variant="outline"
							size="sm"
							disabled={isPending}
							onClick={onRestore}
						>
							Restore
						</Button>
					)}
				</div>
			</div>
			{isOpen && (
				<VersionCode
					project={project}
					name={name}
					versionId={version.version_id}
				/>
			)}
		</div>
	);
}

/** The code is read only while the row is open, so a page of many versions reads one
 * module at a time. */
function VersionCode({
	project,
	name,
	versionId,
}: {
	project: string;
	name: string;
	versionId: string;
}) {
	const { data, isPending, isError } = useQuery({
		queryKey: ["workflow-version-code", project, name, versionId],
		queryFn: () => getWorkflow(project, name, { version: versionId }),
	});
	if (isPending) {
		return <Skeleton className="h-24 w-full" />;
	}
	if (isError) {
		return <p className="text-muted-foreground text-sm">{CODE_FAILED}</p>;
	}
	return (
		<pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">
			{data.code}
		</pre>
	);
}

function readRefusal(error: unknown): string {
	return readProblem(error)?.detail ?? REFUSED;
}
