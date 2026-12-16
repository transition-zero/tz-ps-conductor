import { useLingui } from "@lingui/react/macro";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
	getRouteApi,
	notFound,
	useMatchRoute,
	useRouter,
} from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import {
	getListAllNetworksQueryKey,
	listAllNetworks,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetProjectQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import {
	type ComponentProps,
	type ReactNode,
	type RefObject,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type DataGridHandle,
	fromGridSort,
	toGridSort,
} from "@/components/data-grid";
import {
	PageHeader,
	PageHeaderActions,
	PageHeaderTitle,
} from "@/components/page-header";
import { SearchBox } from "@/components/search-box";
import { NewNetworkButton } from "@/features/home/new-network-button";
import { StartCards } from "@/features/home/start-cards";
import {
	NETWORKS_SORTS,
	WHOLE_PROJECT_PAGE_SIZE,
	WHOLE_PROJECT_READS,
} from "@/features/networks/constants";
import { DeleteNetworksBar } from "@/features/networks/delete-networks-bar";
import {
	NetworksTable,
	NetworksTableSkeleton,
} from "@/features/networks/networks-table";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { filterByName, lastUpdatedFirst } from "@/features/networks/utils";
import { EmptyState } from "@/features/projects/empty-state";
import { pollListsWhileMcpServed } from "@/features/projects/list-poll";
import { ProjectDetails } from "@/features/projects/project-details";
import { ProjectMenu } from "@/features/projects/project-menu";
import { useProjectAction } from "@/features/projects/use-project-action";
import { useRenameProject } from "@/features/projects/use-rename-project";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { Editable, EditableInput, EditablePreview } from "@/ui/editable";
import { FieldError } from "@/ui/field";
import { SearchIcon } from "@/ui/icons";

const routeApi = getRouteApi("/_shell/projects/$project/");

// The page filters and sorts the whole project itself, so it reads every page of the
// listing, and reads them again while the listing moves under it.
export const projectNetworksQueryOptions = (project: string) =>
	queryOptions({
		queryKey: [...getListAllNetworksQueryKey({ project }), "all"],
		retryOnMount: false,
		queryFn: async ({ signal }) => {
			let listing = await readEveryPage(project, signal);
			for (
				let read = 1;
				!listing.isWhole && read < WHOLE_PROJECT_READS;
				read += 1
			)
				listing = await readEveryPage(project, signal);
			return { items: listing.items };
		},
	});

/** Every network the listing answered, and whether it stood still while it was read. */
type ProjectListing = { items: NetworkSummary[]; isWhole: boolean };

// The listing can change between two page reads, and the pages joined across that
// change can miss a row the table would show. Two signs say so: a `total` that moves,
// which an add or a delete gives, and a name that two pages both answer, which a rename
// gives by moving a network across a page boundary it already passed. The read still
// runs to the last page, so the caller always holds the whole listing as it stood,
// never the pages before the change.
const readEveryPage = async (
	project: string,
	signal: AbortSignal,
): Promise<ProjectListing> => {
	const held = new Map<string, NetworkSummary>();
	let rowsRead = 0;
	let total = 0;
	let isWhole = true;
	for (;;) {
		// The offset counts the rows the pages answered, not the names held, so a page
		// that repeats a name still moves the read on to the next page.
		const page = await listAllNetworks(
			{ project, limit: WHOLE_PROJECT_PAGE_SIZE, offset: rowsRead },
			{ signal },
		);
		if (rowsRead > 0 && page.total !== total) isWhole = false;
		total = page.total;
		rowsRead += page.items.length;
		for (const network of page.items) {
			if (held.has(network.name)) isWhole = false;
			held.set(network.name, network);
		}
		if (rowsRead >= total || page.items.length === 0)
			return { items: [...held.values()], isWhole };
	}
};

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
	const [shown, setShown] = useState(name);
	const [followed, setFollowed] = useState<string>();
	const [visit, setVisit] = useState(0);
	if (shown !== name) {
		setShown(name);
		setFollowed(undefined);
		if (name !== followed) setVisit((n) => n + 1);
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
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { data, error } = useQuery({
		...projectNetworksQueryOptions(name),
		refetchInterval: pollListsWhileMcpServed(capabilities),
	});
	if (isApiNotFound(projectError) || isApiNotFound(error)) throw notFound();

	const [removing, setRemoving] = useState<{
		project: string;
		names: string[];
	}>();
	const gone = removing?.project === name ? removing.names : undefined;
	const rows = useMemo(
		() =>
			data?.items
				.filter((network) => !gone?.includes(network.name))
				.sort(lastUpdatedFirst),
		[data, gone],
	);
	const matches = useMemo(
		() => rows && filterByName(rows, search),
		[rows, search],
	);

	let body: ReactNode;
	if (error && !data) {
		body = (
			<p className="text-sm text-destructive">
				{problemOf(error)?.detail ?? t`Could not load the networks. Try again.`}
			</p>
		);
	} else if (!matches || (rows?.length === 0 && !project)) {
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
				onRemovingChange={(chosen) =>
					setRemoving(
						chosen && {
							project: name,
							names: chosen.map((network) => network.name),
						},
					)
				}
				showProject={false}
				sort={toGridSort(sort)}
				onSortChange={(next) => {
					if (!showing(false)) return;
					void navigate({
						search: (prev) => ({
							...prev,
							sort: fromGridSort(next, NETWORKS_SORTS),
						}),
					});
				}}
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
				<ProjectTitle key={visit} name={name} onFollow={setFollowed} />
				<PageHeaderActions className="sm:gap-2.5">
					{project && (
						<div className="-me-1 flex">
							<ProjectDetails
								key={`details-${visit}`}
								project={project}
								onFollow={setFollowed}
								lastUpdated={rows && (rows[0] ?? null)}
								onRename={() =>
									useProjectAction.setState({
										action: "rename",
										project,
										onDeleted: leaveIfShown,
									})
								}
								onDeleted={leaveIfShown}
							/>
						</div>
					)}
					{project && (
						<ProjectMenu
							project={project}
							size="icon-lg"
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
					{project && <NewNetworkButton size="lg" project={name} />}
				</PageHeaderActions>
			</PageHeader>
			<div className="mx-auto max-w-310 px-4 pb-28">{body}</div>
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
	onRemovingChange,
	...props
}: ComponentProps<typeof NetworksTable> & {
	project: string;
	onRemovingChange: ComponentProps<
		typeof DeleteNetworksBar
	>["onRemovingChange"];
	grid: RefObject<DataGridHandle | null>;
	searchBox: RefObject<HTMLInputElement | null>;
}) {
	const [ticked, setTicked] = useState<NetworkSummary[]>([]);

	return (
		<>
			<NetworksTable
				{...props}
				ref={grid}
				networks={networks}
				onSelectionChange={(rows) => {
					setTicked(rows);
					if (
						rows.length === 0 &&
						document.activeElement?.closest("[role=toolbar]")
					)
						grid.current?.focus();
				}}
			/>
			<DeleteNetworksBar
				ticked={ticked}
				shown={networks}
				listPath={getListAllNetworksQueryKey({ project })[0]}
				grid={grid}
				searchBox={searchBox}
				onRemovingChange={onRemovingChange}
			/>
		</>
	);
}

function ProjectTitle({
	name,
	onFollow,
}: {
	name: string;
	onFollow: (name: string) => void;
}) {
	const { t } = useLingui();
	const renameProject = useRenameProject();
	const router = useRouter();
	const [refusal, setRefusal] = useState<string>();
	const refusalId = useId();

	const rename = async (to: string) => {
		setRefusal(undefined);
		let refused: string | undefined;
		try {
			refused = await renameProject(name, to, onFollow);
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
		if (refused !== undefined) {
			setRefusal(refused);
			throw new Error(refused);
		}
	};

	return (
		<div className="-ms-2 me-auto min-w-48 max-w-130 grow basis-0">
			<Editable
				value={name}
				onSubmit={rename}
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
