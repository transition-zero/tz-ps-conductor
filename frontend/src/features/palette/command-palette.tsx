import { useLingui } from "@lingui/react/macro";
import {
	type UseQueryResult,
	useQueries,
	useQuery,
} from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { getGetComponentColumnsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type {
	ComponentTypeSummary,
	Network,
	NetworkStatus,
	NetworkSummary,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getListAllNetworksQueryOptions,
	getListNetworksQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	type ReactNode,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { overlayRows, withoutShadowed } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import { useGoToCell } from "@/features/drafts/use-go-to-cell";
import { recentProjectsQueryOptions } from "@/features/home/recent-projects";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { LastSolveDot } from "@/features/networks/last-solve-dot";
import { useLastSolveWords } from "@/features/networks/use-last-solve-words";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { useResultsWords } from "@/features/networks/use-results-words";
import {
	filterByName,
	lastUpdatedFirst,
	networkOverviewQueryOptions,
	readLastSolve,
	typeLabel,
} from "@/features/networks/utils";
import {
	forgetNetworks,
	readRecentNetworks,
	same,
} from "@/features/palette/recent-networks";
import { useSpinDelay } from "@/features/palette/use-spin-delay";
import {
	type Named,
	namesType,
	searchComponents,
	type TypeNames,
} from "@/features/palette/utils";
import type { UsageEvents } from "@/features/product-tips/events";
import { track } from "@/features/product-tips/track";
import { trackSettled } from "@/features/product-tips/track-settled";
import { useNewProject } from "@/features/projects/use-new-project";
import { isApiNotFound } from "@/lib/errors";
import { cn } from "@/lib/utils";
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/ui/command";
import {
	ArrowDownIcon,
	ArrowUpIcon,
	CircleAlertIcon,
	CornerDownLeftIcon,
	CustomFolder,
	CustomHome,
	CustomNetwork,
	FolderPlusIcon,
	PlusIcon,
} from "@/ui/icons";
import { Kbd } from "@/ui/kbd";
import { Skeleton } from "@/ui/skeleton";

export function CommandPalette({
	open,
	onOpenChange,
	returnFocus,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	returnFocus: RefObject<HTMLElement | null>;
}) {
	const focusTaken = useRef(false);
	// Base UI keeps the closing body when the palette reopens mid-exit; each open reads
	// Recent afresh.
	const [opens, setOpens] = useState(open ? 1 : 0);
	const [wasOpen, setWasOpen] = useState(open);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (open) setOpens(opens + 1);
	}
	return (
		<CommandDialog
			open={open}
			onOpenChange={onOpenChange}
			finalFocus={() => {
				const target = focusTaken.current ? false : returnFocus.current;
				focusTaken.current = false;
				return target;
			}}
		>
			<CommandPaletteBody
				key={opens}
				onPick={(takesFocus) => {
					focusTaken.current = takesFocus;
					onOpenChange(false);
				}}
			/>
		</CommandDialog>
	);
}

type Row = {
	value: string;
	kind: UsageEvents["search_result_picked"]["kind"];
	content: ReactNode;
	run: () => void;
	takesFocus?: boolean;
};

type Group = {
	heading: string;
	rows: Row[] | undefined;
	placeholders: number;
	withProject?: boolean;
	failed?: string;
};

const LIMIT = 8;
const BEFORE_TYPING = 4;
const NOTHING = "\u0000";

function NetworkRow({ network }: { network: Network | NetworkSummary }) {
	return (
		<>
			<CustomNetwork />
			<span className="min-w-0 truncate">{network.name}</span>
			{"latest_run_status" in network ? (
				<LastSolveFacts network={network} />
			) : (
				<ResultsFacts status={network.status ?? "not_run"} />
			)}
			<span className="min-w-0 truncate text-sm text-muted-foreground">
				{network.project}
			</span>
		</>
	);
}

/** A row the networks listing answered, which carries the network's latest run. */
function LastSolveFacts({ network }: { network: NetworkSummary }) {
	const shown = readLastSolve(network);
	const words = useLastSolveWords();
	return (
		<>
			<LastSolveDot status={shown} />
			<span className="sr-only">{words[shown]}</span>
		</>
	);
}

/** A row read from one network's own body, which says nothing about its runs. */
function ResultsFacts({ status }: { status: NetworkStatus }) {
	const words = useResultsWords();
	return (
		<>
			<LastSolveDot status={status} />
			<span className="sr-only">{words[status]}</span>
		</>
	);
}

function CommandPaletteBody({
	onPick,
}: {
	onPick: (takesFocus: boolean) => void;
}) {
	const { t, i18n } = useLingui();
	const navigate = useNavigate();
	const goToCell = useGoToCell();
	const { project, name: networkName } = useParams({ strict: false });
	const inNetwork = project !== undefined && networkName !== undefined;
	const [query, setQuery] = useState("");
	const needle = query.trim();
	const typing = needle !== "";
	const [searched, setSearched] = useState(needle);
	useEffect(() => {
		const timer = setTimeout(() => setSearched(needle), 150);
		return () => clearTimeout(timer);
	}, [needle]);
	const settled = searched === needle;

	const local = useQuery({
		...getListNetworksQueryOptions(project ?? ""),
		enabled: project !== undefined,
		retry: false,
	});
	const [recent] = useState(readRecentNetworks);
	const opened = useQueries({
		// Its own key: a 404 here must not reach the network page behind the palette.
		queries: recent.map(({ project, name }) =>
			getGetNetworkQueryOptions(project, name, undefined, {
				query: {
					queryKey: [...getGetNetworkQueryKey(project, name), "palette-recent"],
					refetchOnMount: "always",
					retry: false,
				},
			}),
		),
		combine: (results) => {
			const checked = results.map((result) =>
				result.isFetchedAfterMount ? result : undefined,
			);
			return {
				pending: checked.some((result) => result === undefined),
				networks: checked.flatMap((result) =>
					result?.isSuccess ? [result.data] : [],
				),
				gone: recent.filter((_, at) => isApiNotFound(checked[at]?.error)),
			};
		},
	});
	const pruned = useRef(new Set<string>());
	useEffect(() => {
		const fresh = opened.gone.filter(
			(entry) => !pruned.current.has(JSON.stringify(entry)),
		);
		for (const entry of fresh) pruned.current.add(JSON.stringify(entry));
		if (fresh.length > 0) forgetNetworks(fresh);
	}, [opened.gone]);
	const latestProjects = useQuery({
		...recentProjectsQueryOptions(),
		retry: false,
	});
	const localMatches = (search: string) =>
		local.data && filterByName(local.data.items, search).sort(lastUpdatedFirst);
	// Settled once per search, so the project's list refetching mid-search does not send it again.
	const matched = project === undefined ? 0 : localMatches(searched)?.length;
	const [asked, setAsked] = useState({ search: searched, matched });
	if (
		asked.search !== searched ||
		(asked.matched === undefined && matched !== undefined)
	)
		setAsked({ search: searched, matched });
	const searchOptions = {
		enabled: searched !== "",
		// Keeps the rows of a search this one refines, never of one the user abandoned.
		placeholderData: <T,>(
			previous: T | undefined,
			previousQuery?: { queryKey: readonly unknown[] },
		) => {
			const before = (
				(previousQuery?.queryKey[1] as { search?: string } | undefined)
					?.search ?? ""
			).toLowerCase();
			const now = searched.toLowerCase();
			return before !== "" && (now.startsWith(before) || before.startsWith(now))
				? previous
				: undefined;
		},
		retry: false,
	};
	const networks = useQuery(
		getListAllNetworksQueryOptions(
			{
				search: searched,
				sort: "-updated_at",
				limit: Math.min(LIMIT + (asked.matched ?? 0), 200),
			},
			{ query: searchOptions },
		),
	);
	const projects = useQuery(
		getListProjectsQueryOptions(
			{ search: searched, sort: "-last_updated_at", limit: LIMIT },
			{ query: searchOptions },
		),
	);

	const network = useQuery({
		...networkOverviewQueryOptions(project ?? "", networkName ?? ""),
		enabled: inNetwork,
		retry: false,
	});
	const declared = useQuery({
		...getListFrameworkComponentTypesQueryOptions(
			network.data?.framework ?? "",
		),
		enabled: network.data !== undefined,
		retry: false,
	});
	const draft = useDraft(project ?? "", networkName ?? "", inNetwork);
	// The held types, and any the draft creates a component in.
	const searchable = useMemo(
		() =>
			network.data && declared.data
				? declared.data.items
						.filter(
							({ url_token }) =>
								(network.data.component_counts?.[url_token] ?? 0) > 0 ||
								draft?.entries.some(
									(entry) => entry.op === "create" && entry.type === url_token,
								),
						)
						.sort(
							(a, b) =>
								a.display.section.rank - b.display.section.rank ||
								a.display.rank - b.display.rank,
						)
				: undefined,
		[network.data, declared.data, draft],
	);
	const held = searchable?.filter(
		({ url_token }) => (network.data?.component_counts?.[url_token] ?? 0) > 0,
	);
	// Every searchable type's names in one read, which the search then filters as typed.
	const names = useQuery({
		...getGetComponentColumnsQueryOptions(project ?? "", networkName ?? "", {
			type: (searchable ?? []).map(({ url_token }) => url_token),
		}),
		enabled:
			inNetwork && typing && searchable !== undefined && searchable.length > 0,
		retry: false,
	});
	// The names the table shows, the draft over the saved read, lower-cased once per read.
	const named = useMemo(
		(): TypeNames[] | undefined =>
			names.data &&
			searchable?.map((type) => ({
				type,
				names: withoutShadowed(
					overlayRows(
						draft,
						type.url_token,
						type.component_type,
						(names.data.types[type.url_token]?.name ?? []).map((name) => ({
							component_type: type.component_type,
							name,
						})),
					),
				)
					.filter((row) => row.status !== "deleted")
					.map(({ key, body: { name } }) => ({
						type,
						key,
						name,
						lower: name.toLowerCase(),
					})),
			})),
		[names.data, searchable, draft],
	);

	const networkItem = (network: Network | NetworkSummary): Row => ({
		value: JSON.stringify(["network", network.project, network.name]),
		kind: "network",
		content: <NetworkRow network={network} />,
		run: () =>
			navigate({
				to: "/projects/$project/networks/$name",
				params: { project: network.project, name: network.name },
			}),
	});
	const projectItem = (name: string): Row => ({
		value: JSON.stringify(["project", name]),
		kind: "project",
		content: (
			<>
				<CustomFolder />
				<span className="min-w-0 truncate">{name}</span>
			</>
		),
		run: () =>
			navigate({ to: "/projects/$project", params: { project: name } }),
	});
	const typeItem = (type: ComponentTypeSummary): Row => ({
		value: JSON.stringify(["type", type.url_token]),
		kind: "component_type",
		content: (
			<>
				<ComponentGlyph glyph={type.display.glyph} />
				<span className="min-w-0 truncate">{typeLabel(type.url_token)}</span>
				<span className="text-sm text-muted-foreground tabular-nums">
					{i18n.number(network.data?.component_counts?.[type.url_token] ?? 0)}
				</span>
			</>
		),
		run: () => {
			track("component_type_opened", {
				component_type: type.url_token,
				advanced: type.display.visibility === "on_expand" ? "yes" : "no",
				via: "search",
			});
			void navigate({
				to: "/projects/$project/networks/$name/components/$type",
				params: {
					project: project ?? "",
					name: networkName ?? "",
					type: type.url_token,
				},
			});
		},
	});
	const componentItem = ({ type, key, name: component }: Named): Row => ({
		value: JSON.stringify(["component", type.url_token, key]),
		kind: "component",
		// The grid focuses the component's cell.
		takesFocus: true,
		content: (
			<>
				<ComponentGlyph glyph={type.display.glyph} />
				<span className="min-w-0 truncate">{component}</span>
				<span className="min-w-0 truncate text-sm text-muted-foreground">
					{typeLabel(type.url_token)}
				</span>
			</>
		),
		run: () =>
			goToCell({
				project: project ?? "",
				name: networkName ?? "",
				type: type.url_token,
				key,
				field: "name",
			}),
	});
	const searchFailed = t`Search failed. Keep typing to retry.`;
	const served = <T,>(result: UseQueryResult<T>, rows: (data: T) => Row[]) => {
		const pending = !settled || result.isFetching || result.isPlaceholderData;
		const found = result.data === undefined ? undefined : rows(result.data);
		return {
			rows: pending && found?.length === 0 ? undefined : found,
			failed: result.isError ? searchFailed : undefined,
		};
	};

	const navigation: Row[] = [
		{ label: t`Home`, icon: CustomHome, run: () => navigate({ to: "/" }) },
		{
			label: t`Projects`,
			icon: CustomFolder,
			run: () => navigate({ to: "/projects" }),
		},
		{
			label: t`Networks`,
			icon: CustomNetwork,
			run: () => navigate({ to: "/networks" }),
		},
		{
			label: t`New project`,
			icon: FolderPlusIcon,
			run: () => useNewProject.setState({ open: true }),
			takesFocus: true,
		},
		{
			label:
				project === undefined ? t`New network` : t`New network in ${project}`,
			icon: PlusIcon,
			run: () => useNewNetwork.getState().open("blank", project),
			takesFocus: true,
		},
	]
		.filter(({ label }) => label.toLowerCase().includes(needle.toLowerCase()))
		.map(({ label, icon: Icon, ...entry }) => ({
			...entry,
			value: JSON.stringify(["navigate", label]),
			kind: "action" as const,
			content: (
				<>
					<Icon />
					<span className="min-w-0 truncate">{label}</span>
				</>
			),
		}));

	const localItems = () => {
		const found = localMatches(needle);
		if (found === undefined) return undefined;
		// The cached list can miss a network created since; the server's answer adds it.
		const fresh =
			settled && !networks.isPlaceholderData
				? (networks.data?.items ?? []).filter(
						(network) =>
							network.project === project &&
							!found.some(({ name }) => name === network.name),
					)
				: [];
		const all: (Network | NetworkSummary)[] = [...found, ...fresh];
		return all.length === 0 && local.isFetching
			? undefined
			: all.sort(lastUpdatedFirst).slice(0, LIMIT).map(networkItem);
	};

	const typesFailed = network.isError || declared.isError;
	const componentsFailed = t`Couldn't load this network's components.`;
	const componentGroups = (): Group[] => {
		if (typesFailed)
			return [
				{
					heading: t`Components`,
					placeholders: 0,
					rows: [],
					failed: componentsFailed,
				},
			];
		const found =
			searchable?.length === 0
				? []
				: named && !names.isFetching
					? searchComponents(named, needle, LIMIT).map(componentItem)
					: undefined;
		return [
			{
				heading: t`Component types`,
				placeholders: 2,
				rows: held?.filter((type) => namesType(type, needle)).map(typeItem),
			},
			{
				heading: t`Components`,
				placeholders: 4,
				withProject: true,
				rows: found,
				failed: names.isError ? componentsFailed : undefined,
			},
		];
	};

	const groups: Group[] = [];
	if (typing) {
		if (inNetwork) groups.push(...componentGroups());
		if (project === undefined)
			groups.push({
				heading: t`Networks`,
				placeholders: 4,
				withProject: true,
				...served(networks, (data) =>
					data.items.slice(0, LIMIT).map(networkItem),
				),
			});
		else
			groups.push(
				{
					heading: t`In ${project}`,
					placeholders: 4,
					withProject: true,
					rows: localItems(),
					failed:
						local.isError && !local.data?.items.length
							? t`Couldn't load this project's networks.`
							: undefined,
				},
				{
					heading: t`Other projects`,
					placeholders: 4,
					withProject: true,
					...served(networks, (data) =>
						data.items
							.filter((network) => network.project !== project)
							.slice(0, LIMIT)
							.map(networkItem),
					),
				},
			);
		groups.push({
			heading: t`Projects`,
			placeholders: 2,
			...served(projects, (data) =>
				data.items.map(({ name }) => projectItem(name)),
			),
		});
	} else {
		if (inNetwork)
			groups.push({
				heading: t`Components`,
				placeholders: BEFORE_TYPING,
				rows: typesFailed ? [] : held?.map(typeItem),
				failed: typesFailed ? componentsFailed : undefined,
			});
		groups.push({
			heading: t`Recent`,
			placeholders: recent.length,
			withProject: true,
			rows: opened.pending ? undefined : opened.networks.map(networkItem),
		});
		if (project !== undefined)
			groups.push({
				heading: t`In ${project}`,
				placeholders: BEFORE_TYPING,
				withProject: true,
				rows: local.data
					? local.data.items
							.filter((network) => !recent.some((each) => same(each, network)))
							.sort(lastUpdatedFirst)
							.slice(0, BEFORE_TYPING)
							.map(networkItem)
					: local.isError
						? []
						: undefined,
			});
		groups.push({
			heading: t`Projects`,
			placeholders: BEFORE_TYPING,
			rows: latestProjects.data
				? latestProjects.data.items
						.slice(0, BEFORE_TYPING)
						.map(({ name }) => projectItem(name))
				: latestProjects.isError
					? []
					: undefined,
		});
	}
	groups.push({ heading: t`Navigate`, placeholders: 0, rows: navigation });
	const shown = groups.filter(
		({ rows, failed }) => failed || rows?.length !== 0,
	);
	const drawnKey = (heading: string) => `${typing}${heading}`;
	const waiting = shown
		.filter(({ rows, failed }) => rows === undefined && !failed)
		.map(({ heading }) => drawnKey(heading));
	const loading = waiting.length > 0;
	// The delay counts from when the search is sent, not from the keystroke, and starts
	// again when typing begins or ends.
	const typingSkeletons = useSpinDelay(loading && typing, settled);
	const idleSkeletons = useSpinDelay(loading && !typing);
	const skeletons = typing ? typingSkeletons : idleSkeletons;
	const holding = loading && !skeletons;
	// Placeholders drawn for the last groups to answer stay for the minimum time; a
	// group that answers while another still loads drops its placeholders at once.
	const [drawn, setDrawn] = useState<string[]>([]);
	if (loading && waiting.join("\n") !== drawn.join("\n")) setDrawn(waiting);
	const listed = holding
		? shown.filter(({ rows, failed }) => rows !== undefined || failed)
		: skeletons
			? groups.flatMap((group) =>
					drawn.includes(drawnKey(group.heading)) && !group.failed
						? [{ ...group, rows: undefined }]
						: shown.includes(group)
							? [group]
							: [],
				)
			: shown;
	const empty = !loading && listed.length === 0;
	const resultCount =
		typing && settled && !loading
			? shown.reduce((count, { rows }) => count + (rows?.length ?? 0), 0)
			: undefined;
	useEffect(() => {
		if (resultCount !== undefined)
			trackSettled("search_typed", { result_count: resultCount });
	}, [resultCount]);
	const failures = [
		...new Set(groups.flatMap(({ failed }) => (failed ? [failed] : []))),
	];

	const spinning = useSpinDelay(
		typing &&
			(local.isFetching ||
				networks.isFetching ||
				projects.isFetching ||
				names.isFetching),
	);

	// cmdk selects its first item on every search and mount, even under a group still
	// loading above it or with the rows unchanged. Any move the user did not make is
	// undone by renewing `value` (cmdk trims the space), and while a group above is
	// loading a value no item has keeps Enter from opening a row the user has not seen.
	const first = (holding ? shown : listed).find(({ failed }) => !failed)
		?.rows?.[0]?.value;
	const shape = [
		needle,
		...shown.map(({ rows, failed }) =>
			failed ? "!" : (rows?.map(({ value }) => value).join() ?? "…"),
		),
	].join("\n");
	const [picked, setPicked] = useState<{ shape: string; value: string }>();
	if (picked && picked.shape !== shape) setPicked(undefined);
	const [renewed, setRenewed] = useState(false);
	const moving = useRef(false);
	const userMoves = () => {
		moving.current = true;
		setTimeout(() => {
			moving.current = false;
		});
	};
	const selected = picked?.shape === shape ? picked.value : (first ?? NOTHING);
	const root = useRef<HTMLDivElement>(null);
	// cmdk scrolls only a selection it makes itself, not one set through `value`.
	useEffect(() => {
		root.current
			?.querySelector(`[cmdk-item][data-value="${CSS.escape(selected)}"]`)
			?.scrollIntoView({ block: "nearest" });
	}, [selected]);

	return (
		<Command
			ref={root}
			shouldFilter={false}
			loop
			vimBindings={false}
			value={renewed ? `${selected} ` : selected}
			onValueChange={(value) => {
				if (moving.current) setPicked({ shape, value });
				else if (value !== selected) setRenewed((was) => !was);
			}}
			onKeyDownCapture={(event) => {
				if (/^(Arrow|Home$|End$)/.test(event.key)) userMoves();
			}}
			onPointerMoveCapture={userMoves}
		>
			<CommandInput
				autoFocus
				value={query}
				onValueChange={setQuery}
				placeholder={t`Search…`}
				pending={spinning}
			>
				<Kbd>{t`Esc`}</Kbd>
			</CommandInput>
			<CommandList>
				{empty && (
					<CommandEmpty aria-hidden>{t`No results found.`}</CommandEmpty>
				)}
				{listed.map(({ heading, rows, placeholders, withProject, failed }) => (
					<CommandGroup
						key={heading}
						heading={
							rows === undefined && !failed ? (
								<span className="text-foreground-faint">{heading}</span>
							) : (
								heading
							)
						}
					>
						{failed ? (
							<div className="flex h-10 items-center gap-3 px-3 text-sm">
								<CircleAlertIcon className="size-4.25 shrink-0 text-destructive" />
								{failed}
							</div>
						) : rows === undefined ? (
							PLACEHOLDER_WIDTHS.slice(0, placeholders).map((width) => (
								<CommandPalettePlaceholder
									key={width}
									width={width}
									withProject={withProject}
								/>
							))
						) : (
							rows.map(({ value, kind, content, run, takesFocus = false }) => (
								<CommandItem
									key={value}
									value={value}
									onSelect={() => {
										track("search_result_picked", { kind });
										onPick(takesFocus);
										run();
									}}
								>
									{content}
								</CommandItem>
							))
						)}
					</CommandGroup>
				))}
			</CommandList>
			<div role="status" className="sr-only">
				{[
					...(empty ? [t`No results found.`] : []),
					...failures,
					...((typing ? spinning : skeletons) ? [t`Loading…`] : []),
				].join(" ")}
			</div>
			<footer className="flex h-11 items-center gap-5 border-t px-6 text-sm text-muted-foreground">
				<span className="flex items-center gap-1.5">
					<Kbd>
						<ArrowUpIcon />
						<ArrowDownIcon />
					</Kbd>
					{t`Navigate`}
				</span>
				<span className="flex items-center gap-1.5">
					<Kbd>
						<CornerDownLeftIcon />
					</Kbd>
					{t`Open`}
				</span>
				<span className="flex items-center gap-1.5">
					<Kbd>{t`Esc`}</Kbd>
					{t`Close`}
				</span>
			</footer>
		</Command>
	);
}

const PLACEHOLDER_WIDTHS = ["w-52", "w-40", "w-56", "w-44"];

function CommandPalettePlaceholder({
	width,
	withProject = false,
}: {
	width: string;
	withProject?: boolean;
}) {
	return (
		<div aria-hidden className="flex h-10 items-center gap-3 px-3">
			<Skeleton className="size-4 rounded-sm" />
			<Skeleton className={cn("h-2.5 rounded-full", width)} />
			{withProject && <Skeleton className="h-2.5 w-24 rounded-full" />}
		</div>
	);
}
