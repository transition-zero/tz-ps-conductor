import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import {
	getRouteApi,
	notFound,
	useMatchRoute,
	useRouter,
} from "@tanstack/react-router";
import { getListNetworksQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetProjectQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { type ReactNode, useId, useMemo, useState } from "react";
import type { DataGridSort } from "@/components/data-grid";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { SearchBox } from "@/components/search-box";
import { NewNetworkButton } from "@/features/home/new-network-button";
import { StartCards } from "@/features/home/start-cards";
import {
	NetworksTable,
	NetworksTableSkeleton,
} from "@/features/networks/networks-table";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { networkRow } from "@/features/networks/utils";
import { EmptyState } from "@/features/projects/empty-state";
import { ProjectMenu } from "@/features/projects/project-menu";
import { useRenameProject } from "@/features/projects/use-rename-project";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { Button } from "@/ui/button";
import { Editable, EditableInput, EditablePreview } from "@/ui/editable";
import { FieldError } from "@/ui/field";
import { CircleAlertIcon, SearchIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/");

export const projectNetworksQueryOptions = (project: string) =>
	getListNetworksQueryOptions(project, { query: { retryOnMount: false } });

export function ProjectPage() {
	const { t } = useLingui();
	const { project: name } = routeApi.useParams();
	const { search, sort } = routeApi.useSearch();
	const navigate = routeApi.useNavigate();
	const matchRoute = useMatchRoute();
	const openNewNetwork = useNewNetwork((state) => state.open);
	const [renaming, setRenaming] = useState(false);
	const [renamingIn, setRenamingIn] = useState(name);
	if (renamingIn !== name) {
		setRenamingIn(name);
		setRenaming(false);
	}
	const { data: project, error: projectError } = useQuery(
		getGetProjectQueryOptions(name),
	);
	const { data, error, refetch } = useQuery(projectNetworksQueryOptions(name));
	if (isApiNotFound(projectError) || isApiNotFound(error)) throw notFound();

	const rows = useMemo(
		() =>
			data?.items
				.map(networkRow)
				.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)),
		[data],
	);
	const matches = useMemo(() => {
		const wanted = search?.toLowerCase();
		return wanted
			? rows?.filter((row) => row.name.toLowerCase().includes(wanted))
			: rows;
	}, [rows, search]);
	const gridSort: DataGridSort | null = sort
		? sort.startsWith("-")
			? { colId: sort.slice(1), direction: "desc" }
			: { colId: sort, direction: "asc" }
		: null;

	const failed = error && !data;
	let body: ReactNode;
	if (failed) {
		body = (
			<EmptyState
				icon={<CircleAlertIcon />}
				title={t`Could not load networks`}
				description={problemOf(error)?.detail ?? t`Try again.`}
			>
				<Button variant="outline" onClick={() => void refetch()}>
					{t`Retry`}
				</Button>
			</EmptyState>
		);
	} else if (!matches) {
		body = <NetworksTableSkeleton />;
	} else if (rows?.length === 0) {
		body = (
			<StartCards
				heading={false}
				onImport={() => openNewNetwork("import", name)}
				onBlank={() => openNewNetwork("blank", name)}
			/>
		);
	} else {
		body = (
			<NetworksTable
				networks={matches}
				showProject={false}
				sort={gridSort}
				onSortChange={(next) =>
					void navigate({
						search: (prev) => ({
							...prev,
							sort: next
								? `${next.direction === "desc" ? "-" : ""}${next.colId}`
								: undefined,
						}),
					})
				}
				noRows={
					<EmptyState
						icon={<SearchIcon />}
						title={t`No networks found`}
						description={t`Try a different name.`}
					/>
				}
			/>
		);
	}

	return (
		<div>
			<PageHeader>
				<ProjectTitle
					name={name}
					editing={renaming}
					onEditingChange={setRenaming}
				/>
				<PageHeaderActions>
					{project && (
						<ProjectMenu
							project={project}
							onRename={() => setRenaming(true)}
							onDeleted={async () => {
								if (
									matchRoute({
										to: "/projects/$project",
										params: { project: name },
										fuzzy: true,
									})
								)
									await navigate({ to: "/projects" });
							}}
						/>
					)}
					{!failed && rows?.length !== 0 && (
						<SearchBox
							key={name}
							kind="networks"
							search={search}
							onSearch={(next) =>
								void navigate({
									search: (prev) => ({ ...prev, search: next }),
									replace: true,
								})
							}
						/>
					)}
					{project && (
						<NewNetworkButton
							onBlank={() => openNewNetwork("blank", name)}
							onImport={() => openNewNetwork("import", name)}
						/>
					)}
				</PageHeaderActions>
			</PageHeader>
			<div className="mx-auto max-w-7xl px-8 pb-8">{body}</div>
			<p role="status" className="sr-only">
				{rows?.length !== 0 && matches?.length === 0 && (
					<>
						{t`No networks found`} {t`Try a different name.`}
					</>
				)}
			</p>
		</div>
	);
}

function ProjectTitle({
	name,
	editing,
	onEditingChange,
}: {
	name: string;
	editing: boolean;
	onEditingChange: (editing: boolean) => void;
}) {
	const { t } = useLingui();
	const renameProject = useRenameProject();
	const router = useRouter();
	const [refusal, setRefusal] = useState<string>();
	const [shownName, setShownName] = useState(name);
	const refusalId = useId();
	if (shownName !== name) {
		setShownName(name);
		setRefusal(undefined);
	}

	const rename = async (to: string) => {
		setRefusal(undefined);
		try {
			await renameProject(name, to);
		} catch (error) {
			const page = router.state.matches.find(
				(match) => match.routeId === "/_shell/projects/$project/",
			);
			if (page?.params.project !== name) return;
			setRefusal(
				problemOf(error)?.detail ?? t`Could not rename the project. Try again.`,
			);
			throw error;
		}
	};

	return (
		<div className="-ms-2 me-auto min-w-48 max-w-130 grow basis-0">
			<Editable
				value={name}
				onSubmit={rename}
				editing={editing}
				onEditingChange={onEditingChange}
				onCancel={() => setRefusal(undefined)}
				aria-label={t`Project name`}
				className="w-fit max-w-full"
			>
				<PageHeaderTitle>
					<EditablePreview className="truncate whitespace-nowrap" />
					<EditableInput
						aria-invalid={refusal !== undefined}
						aria-describedby={refusal ? refusalId : undefined}
						onChange={() => setRefusal(undefined)}
					/>
				</PageHeaderTitle>
				<FieldError id={refusalId} className="px-2 wrap-anywhere">
					{refusal}
				</FieldError>
			</Editable>
		</div>
	);
}
