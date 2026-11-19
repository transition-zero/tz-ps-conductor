import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	getRouteApi,
	notFound,
	useMatchRoute,
	useRouter,
} from "@tanstack/react-router";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import {
	getGetNetworkQueryKey,
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
	useDeleteNetwork,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetProjectQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import {
	type ComponentProps,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { DataGridHandle, DataGridSort } from "@/components/data-grid";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { SearchBox } from "@/components/search-box";
import { SelectionBar, SelectionBarAction } from "@/components/selection-bar";
import { NewNetworkButton } from "@/features/home/new-network-button";
import { StartCards } from "@/features/home/start-cards";
import { DeleteNetworksDialog } from "@/features/networks/delete-networks-dialog";
import {
	NetworksTable,
	NetworksTableSkeleton,
} from "@/features/networks/networks-table";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { networkRow } from "@/features/networks/utils";
import { EmptyState } from "@/features/projects/empty-state";
import { ProjectDetails } from "@/features/projects/project-details";
import { ProjectMenu } from "@/features/projects/project-menu";
import { useRefreshLists } from "@/features/projects/use-refresh-lists";
import { useRenameProject } from "@/features/projects/use-rename-project";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { removeListItems, removePath } from "@/lib/query-client";
import { Editable, EditableInput, EditablePreview } from "@/ui/editable";
import { FieldError } from "@/ui/field";
import { SearchIcon, Trash2Icon } from "@/ui/icons";
import { toast } from "@/ui/toast";

const routeApi = getRouteApi("/_shell/projects/$project/");

export const projectNetworksQueryOptions = (project: string) =>
	getListNetworksQueryOptions(project, { query: { retryOnMount: false } });

export function ProjectPage() {
	const { t } = useLingui();
	const { project: name } = routeApi.useParams();
	const { search, sort } = routeApi.useSearch();
	const navigate = routeApi.useNavigate();
	const matchRoute = useMatchRoute();
	const router = useRouter();
	const openNewNetwork = useNewNetwork((state) => state.open);
	const searchBox = useRef<HTMLInputElement>(null);
	const grid = useRef<DataGridHandle>(null);
	const [renaming, setRenaming] = useState(false);
	const [renamingIn, setRenamingIn] = useState(name);
	if (renamingIn !== name) {
		setRenamingIn(name);
		setRenaming(false);
	}
	const showing = (fuzzy: boolean) =>
		Boolean(
			matchRoute({
				to: "/projects/$project",
				params: { project: name },
				fuzzy,
				pending: router.state.status === "pending",
			}),
		);
	const leaveIfShown = async () => {
		if (showing(true)) await navigate({ to: "/projects" });
	};
	const { data: project, error: projectError } = useQuery(
		getGetProjectQueryOptions(name),
	);
	const { data, error } = useQuery(projectNetworksQueryOptions(name));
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

	let body: ReactNode;
	if (error && !data) {
		body = (
			<p className="text-sm text-destructive">
				{problemOf(error)?.detail ?? t`Could not load the networks. Try again.`}
			</p>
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
			<ProjectNetworks
				key={name}
				project={name}
				grid={grid}
				searchBox={searchBox}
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
						<ProjectDetails
							key={`details-${name}`}
							project={project}
							lastUpdated={rows && (rows[0] ?? null)}
							onRename={() => setRenaming(true)}
							onDeleted={leaveIfShown}
						/>
					)}
					{project && (
						<ProjectMenu
							project={project}
							onRename={() => setRenaming(true)}
							onDeleted={leaveIfShown}
						/>
					)}
					{rows?.length !== 0 && (
						<SearchBox
							ref={searchBox}
							key={name}
							kind="networks"
							search={search}
							onType={() => grid.current?.deselectAll()}
							onSearch={(next) => {
								if (!showing(false)) return;
								grid.current?.deselectAll();
								void navigate({
									search: (prev) => ({ ...prev, search: next }),
									replace: true,
								});
							}}
						/>
					)}
					{project && (
						<NewNetworkButton
							size="lg"
							onBlank={() => openNewNetwork("blank", name)}
							onImport={() => openNewNetwork("import", name)}
						/>
					)}
				</PageHeaderActions>
			</PageHeader>
			<div className="mx-auto max-w-7xl px-8 pb-28">{body}</div>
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

function ProjectNetworks({
	project,
	grid,
	searchBox,
	networks,
	...props
}: ComponentProps<typeof NetworksTable> & {
	project: string;
	grid: RefObject<DataGridHandle | null>;
	searchBox: RefObject<HTMLInputElement | null>;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const refresh = useRefreshLists();
	const [ticked, setTicked] = useState<NetworkSummary[]>([]);
	const [deleting, setDeleting] = useState(false);
	const [confirming, setConfirming] = useState<{
		open: boolean;
		networks: NetworkSummary[];
		deleted?: boolean;
	}>({ open: false, networks: [] });
	const deleteNetwork = useDeleteNetwork({
		mutation: {
			onSuccess: (_, variables) =>
				removePath(
					queryClient,
					getGetNetworkQueryKey(variables.project, variables.name)[0],
				),
			onError: (error, { name }) => {
				const detail = problemOf(error)?.detail;
				toast.add({
					title: detail
						? t`Could not delete ${name}: ${detail}`
						: t`Could not delete ${name}. Try again.`,
					type: "error",
				});
			},
		},
	});

	const dialogOpen = confirming.open;
	useEffect(() => {
		if (ticked.length === 0 || dialogOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.defaultPrevented)
				grid.current?.deselectAll();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [ticked.length, dialogOpen, grid]);

	const remove = async (chosen: NetworkSummary[]) => {
		setConfirming({ open: false, networks: chosen, deleted: true });
		setDeleting(true);
		grid.current?.deselectAll();
		const path = getListNetworksQueryKey(project)[0];
		await queryClient.cancelQueries({ queryKey: [path] });
		const before = queryClient.getQueriesData<{
			items: Network[];
			total?: number;
		}>({ queryKey: [path] });
		removeListItems<Network>(queryClient, path, (item) =>
			chosen.some((network) => network.name === item.name),
		);
		const settled = await Promise.allSettled(
			chosen.map((network) =>
				deleteNetwork.mutateAsync({ project, name: network.name }),
			),
		);
		const refused = chosen.filter((_, i) => settled[i]?.status === "rejected");
		removeListItems<Network>(queryClient, path, (item) =>
			chosen.some(
				(network, i) =>
					network.name === item.name && settled[i]?.status === "fulfilled",
			),
		);
		for (const [key, page] of before) {
			const back =
				page?.items.filter((item) =>
					refused.some((network) => network.name === item.name),
				) ?? [];
			queryClient.setQueryData<{ items: Network[]; total?: number }>(
				key,
				(now) => {
					const missing = back.filter(
						(item) => !now?.items.some((has) => has.name === item.name),
					);
					if (!now || missing.length === 0) return now;
					return {
						...now,
						items: [...now.items, ...missing],
						...(now.total !== undefined && {
							total: now.total + missing.length,
						}),
					};
				},
			);
		}
		const deleted = chosen.length - refused.length;
		if (deleted > 0)
			toast.add({
				title: t`Deleted ${plural(deleted, { one: "# network", other: "# networks" })}`,
				type: "success",
			});
		await refresh().finally(() => setDeleting(false));
	};

	return (
		<>
			<NetworksTable
				{...props}
				ref={grid}
				networks={networks}
				onSelectionChange={(rows) => {
					setTicked(rows);
					if (rows.length > 0) return;
					if (document.activeElement?.closest("[role=toolbar]"))
						grid.current?.focus();
					setConfirming((prev) => ({ ...prev, open: false }));
				}}
			/>
			<SelectionBar
				count={ticked.length}
				onClear={() => grid.current?.deselectAll()}
			>
				<SelectionBarAction
					variant="destructive"
					disabled={deleting}
					onClick={() => setConfirming({ open: true, networks: ticked })}
				>
					<Trash2Icon />
					{t`Delete…`}
				</SelectionBarAction>
			</SelectionBar>
			<DeleteNetworksDialog
				open={confirming.open}
				networks={confirming.networks}
				onOpenChange={(open) => setConfirming((prev) => ({ ...prev, open }))}
				onDelete={(chosen) => void remove(chosen)}
				finalFocus={() => {
					if (!confirming.deleted && ticked.length > 0) return true;
					const emptied =
						networks.length === 0 ||
						(confirming.deleted &&
							networks.every((network) =>
								confirming.networks.some((gone) => gone.name === network.name),
							));
					(emptied ? searchBox.current : grid.current)?.focus();
					return false;
				}}
			/>
		</>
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
