import { Menu } from "@base-ui/react/menu";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useMatch } from "@tanstack/react-router";
import { getGetCapabilitiesQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model";
import type { StoredWorkflow } from "@tz-ps-conductor/sdk/generated/model/storedWorkflow";
import {
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListNetworksQueryOptions,
	getListNetworkVersionsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListProjectsQueryOptions } from "@tz-ps-conductor/sdk/generated/projects/projects";
import { getListWorkflowsQueryOptions } from "@tz-ps-conductor/sdk/generated/workflow-runs/workflow-runs";
import {
	getGetWorkflowQueryKey,
	getListWorkflowVersionsQueryOptions,
	getWorkflow,
} from "@tz-ps-conductor/sdk/generated/workflows/workflows";
import {
	type ReactElement,
	type ReactNode,
	type RefObject,
	useState,
} from "react";
import { takeOverDraft } from "@/features/drafts/draft-lock";
import { useDiscardDraft } from "@/features/drafts/use-discard-draft";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { useStaleWords } from "@/features/drafts/use-stale-words";
import { changeCount } from "@/features/drafts/utils";
import { CHANGES_REVEAL, CHANGES_SLOT } from "@/features/history/constants";
import { changesLink, changesPair } from "@/features/history/utils";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { useNameBeingSaved } from "@/features/networks/use-name-being-saved";
import { pollListsWhileMcpServed } from "@/features/projects/list-poll";
import { VERSION_CHIP_ID } from "@/features/shell/constants";
import { keepsNetworkHistory } from "@/features/shell/keeps-history";
import { placeLink } from "@/features/shell/place-link";
import { useCurrentPlace } from "@/features/shell/use-current-place";
import { useReadOnlyVersion } from "@/features/shell/use-read-only-version";
import { useNewWorkflow } from "@/features/workflows/use-new-workflow";
import { useWorkflowDrafts } from "@/features/workflows/use-workflow-drafts";
import { useWorkflowView } from "@/features/workflows/use-workflow-view";
import {
	inOrder,
	storedWorkflowNames,
	storedWorkflowQueryOptions,
	unversionedDraftNames,
	workflowsAvailable,
} from "@/features/workflows/utils";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	CheckIcon,
	ChevronDownIcon,
	CopyIcon,
	CustomNetwork,
	FolderOpenIcon,
	FoldersIcon,
	HistoryIcon,
	LockIcon,
	type LucideIcon,
	PlusIcon,
	SearchIcon,
	WorkflowIcon,
} from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";
import { Skeleton } from "@/ui/skeleton";

type FooterItem = {
	label: string;
	Icon: LucideIcon;
	link: ReactElement | null;
	onSelect?: () => void;
};

function Switcher({
	id,
	trigger,
	label,
	className,
	search,
	query,
	onIntent,
	lead,
	children,
	footer,
	title,
	container,
	wide = false,
}: {
	id?: string;
	trigger: ReactNode;
	label: string;
	title?: string;
	className?: string;
	search?: string;
	query: { value: string; onValueChange: (value: string) => void };
	// Starts the reads the menu will show, before it opens.
	onIntent?: () => void;
	// At the top of the list, kept while the search filters it.
	lead?: ReactNode;
	// Mounted only while the menu is open, so its reads wait for the menu.
	children?: ReactNode;
	footer: FooterItem[];
	container?: RefObject<HTMLElement | null>;
	wide?: boolean;
}) {
	return (
		<Menu.FilterProvider {...query} filter={null}>
			<DropdownMenu>
				<DropdownMenuTrigger
					id={id}
					aria-label={label}
					title={title}
					onPointerEnter={onIntent}
					onFocus={onIntent}
					className={cn(
						"flex h-8 min-w-0 items-center gap-1.5 rounded-lg ps-1.5 pe-1 text-md text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground",
						className,
					)}
				>
					{trigger}
				</DropdownMenuTrigger>
				<DropdownMenuContent
					variant="elevated"
					container={container}
					className={cn("flex w-80 flex-col", wide && "w-88")}
				>
					{search !== undefined && (
						<div className="flex h-10 shrink-0 items-center gap-2 rounded-lg bg-background px-3">
							<SearchIcon className="size-4 text-foreground-secondary" />
							<Menu.Input
								placeholder={search}
								aria-label={search}
								className="h-full flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
							/>
						</div>
					)}
					<Menu.List className="mt-1.5 flex min-h-0 flex-col">
						{lead}
						{children !== undefined && (
							<>
								<ScrollArea className="-mx-2 flex max-h-96 min-h-0 flex-col">
									<div className="px-2">{children}</div>
								</ScrollArea>
								{footer.length > 0 && <DropdownMenuSeparator />}
							</>
						)}
						<div className="shrink-0">
							{footer.map(({ label, Icon, link, onSelect }) =>
								onSelect ? (
									<DropdownMenuItem
										key={label}
										label={label}
										onClick={onSelect}
									>
										<Icon />
										<span className="truncate">{label}</span>
									</DropdownMenuItem>
								) : link ? (
									<DropdownMenuItem key={label} label={label} render={link}>
										<Icon />
										<span className="truncate">{label}</span>
									</DropdownMenuItem>
								) : (
									<DropdownMenuItem key={label} label={label} disabled>
										<Icon />
										<span className="truncate">{label}</span>
									</DropdownMenuItem>
								),
							)}
						</div>
					</Menu.List>
				</DropdownMenuContent>
			</DropdownMenu>
		</Menu.FilterProvider>
	);
}

function SwitcherGroup({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) {
	return (
		<DropdownMenuGroup className="pt-2 not-first:pt-4">
			<DropdownMenuLabel className="px-3 pt-0 pb-1.5">
				{label}
			</DropdownMenuLabel>
			{children}
		</DropdownMenuGroup>
	);
}

function NoMatch({ children }: { children: ReactNode }) {
	return (
		<div className="px-3 py-3 text-sm text-muted-foreground">{children}</div>
	);
}

function matches(text: string, query: string) {
	return text.toLowerCase().includes(query.trim().toLowerCase());
}

const QUIET_CRUMB =
	"flex h-9 min-w-0 items-center rounded-lg ps-2.5 pe-3 text-sm transition-colors hover:bg-accent hover:text-foreground";

function Slash() {
	return (
		<span
			aria-hidden
			className="-me-0.5 shrink-0 text-xl font-extralight text-border-strong select-none"
		>
			/
		</span>
	);
}

function ProjectList({ project, query }: { project: string; query: string }) {
	const { t } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const { data } = useQuery(
		getListProjectsQueryOptions(
			{ limit: 200 },
			{ query: { refetchInterval: pollListsWhileMcpServed(capabilities) } },
		),
	);
	if (data === undefined) return null;
	const listed = data.items.filter(({ name }) => matches(name, query));
	if (listed.length === 0) {
		return <NoMatch>{t`No projects match “${query.trim()}”`}</NoMatch>;
	}
	return (
		<>
			{listed.map(({ name }) => (
				<DropdownMenuItem
					key={name}
					render={<Link to="/projects/$project" params={{ project: name }} />}
				>
					<span className="min-w-0 flex-1 truncate">{name}</span>
					{name === project && <CheckIcon />}
				</DropdownMenuItem>
			))}
		</>
	);
}

export function ProjectCrumb({
	project,
	inNetwork,
	quiet = false,
	container,
}: {
	project: string;
	inNetwork: boolean;
	// Full view's plain link, without the switcher.
	quiet?: boolean;
	container?: RefObject<HTMLElement | null>;
}) {
	const { t } = useLingui();
	const [query, setQuery] = useState("");
	if (quiet)
		return (
			<>
				<Link
					to="/projects/$project"
					params={{ project }}
					title={project}
					className={cn(QUIET_CRUMB, "text-foreground-secondary")}
				>
					<span className="truncate">{project}</span>
				</Link>
				{inNetwork && <Slash />}
			</>
		);
	return (
		<>
			<Switcher
				label={t`Project ${project}, switch project`}
				container={container}
				className="ms-1 max-w-60"
				trigger={
					// A narrow bar keeps only the folder icon.
					<span title={project} className="flex min-w-0 items-center gap-1.5">
						<FolderOpenIcon
							className="hidden size-4 shrink-0 @max-xl:block"
							strokeWidth={1.75}
						/>
						<span className="truncate @max-xl:hidden">{project}</span>
						<ChevronDownIcon className="size-4 shrink-0 @max-xl:hidden" />
					</span>
				}
				search={t`Search projects`}
				query={{ value: query, onValueChange: setQuery }}
				footer={[
					{
						label: t`All projects`,
						Icon: FoldersIcon,
						link: <Link to="/projects" />,
					},
				]}
			>
				<ProjectList project={project} query={query} />
			</Switcher>
			{inNetwork && <Slash />}
		</>
	);
}

// The place the crumb stands on, marked with a check among the project's items.
type Here =
	| { kind: "network"; name: string; savingTo?: string }
	| { kind: "workflow"; name: string; opensDraft: boolean };

function ProjectItems({
	project,
	here,
	available,
	query,
}: {
	project: string;
	here: Here;
	available: boolean;
	query: string;
}) {
	const { t } = useLingui();
	const place = useCurrentPlace();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const networks = useQuery(
		getListNetworksQueryOptions(project, {
			query: { refetchInterval: pollListsWhileMcpServed(capabilities) },
		}),
	).data;
	const workflows = useQuery(
		getListWorkflowsQueryOptions(project, { query: { enabled: available } }),
	);
	const drafts = useWorkflowDrafts((state) => state.drafts);
	const failed = available && workflows.isError && workflows.data === undefined;
	const workflowsRead = available && (workflows.data !== undefined || failed);
	if (networks === undefined && !workflowsRead) return null;
	// The list holds the old name until the rename writes the new one in.
	const currentNetwork =
		here.kind !== "network"
			? undefined
			: networks?.items.some((network) => network.name === here.name)
				? here.name
				: here.savingTo;
	const listedNetworks = (networks?.items ?? []).filter((network) =>
		matches(network.name, query),
	);
	const listedWorkflows = workflowsRead
		? [
				...unversionedDraftNames(drafts, project).map((name) => ({
					name,
					draft: true,
				})),
				...storedWorkflowNames(workflows.data?.items ?? []).map((name) => ({
					name,
					draft: false,
				})),
			].filter((each) => matches(each.name, query))
		: [];
	const searched = query.trim();
	return (
		<>
			{listedNetworks.length + listedWorkflows.length === 0 &&
				searched !== "" && (
					<NoMatch>
						{available
							? t`No networks or workflows match “${searched}”`
							: t`No networks match “${searched}”`}
					</NoMatch>
				)}
			{listedNetworks.map((network) => (
				<DropdownMenuItem
					key={`network/${network.name}`}
					render={<Link {...placeLink(project, network.name, null, place)} />}
				>
					{available && <CustomNetwork />}
					<span className="min-w-0 flex-1 truncate">{network.name}</span>
					{network.name === currentNetwork && <CheckIcon />}
				</DropdownMenuItem>
			))}
			{listedWorkflows.map((each) => (
				<DropdownMenuItem
					key={`workflow/${each.draft}/${each.name}`}
					render={
						<Link
							to="/projects/$project/workflows/$workflow"
							params={{ project, workflow: each.name }}
							search={each.draft ? { draft: true } : {}}
						/>
					}
				>
					<WorkflowIcon />
					<span className="min-w-0 flex-1 truncate">{each.name}</span>
					{each.draft && (
						<span className="text-xs text-muted-foreground">{t`Unsaved`}</span>
					)}
					{here.kind === "workflow" &&
						each.name === here.name &&
						each.draft === here.opensDraft && <CheckIcon />}
				</DropdownMenuItem>
			))}
			{failed && <NoMatch>{t`Could not load the workflows`}</NoMatch>}
		</>
	);
}

// Both crumbs list the project's networks and, where the server runs them, its workflows.
function useProjectItemsWords(project: string) {
	const { t } = useLingui();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const available = workflowsAvailable(capabilities.data);
	return {
		available,
		search: available ? t`Search networks and workflows` : t`Search networks`,
		footer: available
			? [
					{
						label: t`All networks and workflows in this project`,
						Icon: FolderOpenIcon,
						link: <Link to="/projects/$project" params={{ project }} />,
					},
					{
						label: t`New workflow`,
						Icon: PlusIcon,
						link: null,
						onSelect: () => useNewWorkflow.getState().open(project),
					},
				]
			: [
					{
						label: t`All networks in this project`,
						Icon: FolderOpenIcon,
						link: <Link to="/projects/$project" params={{ project }} />,
					},
				],
	};
}

export function NetworkCrumb({
	project,
	name: inUrl,
	quiet = false,
	container,
}: {
	project: string;
	name: string;
	// Full view's plain link, without the switcher or the slash before the version.
	quiet?: boolean;
	container?: RefObject<HTMLElement | null>;
}) {
	const { t } = useLingui();
	const [query, setQuery] = useState("");
	const savingTo = useNameBeingSaved(project, inUrl);
	const words = useProjectItemsWords(project);
	const name = savingTo ?? inUrl;
	if (quiet)
		return (
			<Link
				to="/projects/$project/networks/$name"
				params={{ project, name: inUrl }}
				title={name}
				className={cn(QUIET_CRUMB, "font-medium text-foreground")}
			>
				<span className="truncate">{name}</span>
			</Link>
		);
	return (
		<>
			<Switcher
				label={
					words.available
						? t`Network ${name}, switch network or workflow`
						: t`Network ${name}, switch network`
				}
				title={name}
				container={container}
				className="max-w-90"
				trigger={
					<>
						<span className="truncate text-foreground">{name}</span>
						<ChevronDownIcon className="size-4 shrink-0" />
					</>
				}
				search={words.search}
				query={{ value: query, onValueChange: setQuery }}
				footer={words.footer}
				wide
			>
				<ProjectItems
					project={project}
					here={{ kind: "network", name: inUrl, savingTo }}
					available={words.available}
					query={query}
				/>
			</Switcher>
			<Slash />
		</>
	);
}

export function WorkflowCrumb({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t } = useLingui();
	const [query, setQuery] = useState("");
	const words = useProjectItemsWords(project);
	const opens = useMatch({
		from: "/_shell/projects/$project/workflows/$workflow",
		shouldThrow: false,
	})?.context.opens;
	return (
		<Switcher
			label={t`Workflow ${name}, switch network or workflow`}
			title={name}
			className="max-w-90"
			trigger={
				<>
					<span className="truncate text-foreground">{name}</span>
					<ChevronDownIcon className="size-4 shrink-0" />
				</>
			}
			search={words.search}
			query={{ value: query, onValueChange: setQuery }}
			footer={words.footer}
			wide
		>
			<ProjectItems
				project={project}
				here={{ kind: "workflow", name, opensDraft: opens === "draft" }}
				available={words.available}
				query={query}
			/>
		</Switcher>
	);
}

function VersionItem({
	version,
	link,
	mark,
	changes,
}: {
	version: NetworkVersion;
	link: ReactElement;
	mark?: ReactNode;
	changes?: ReactElement;
}) {
	const { t, i18n } = useLingui();
	const number = i18n.number(version.version_number);
	const { title } = version;
	return (
		<div className="group/row relative w-0 min-w-full">
			<DropdownMenuItem render={link}>
				<span className="w-7 shrink-0 text-sm font-medium text-foreground-secondary tabular-nums">
					{t`v${number}`}
				</span>
				<span className="min-w-0 flex-1 truncate">{version.title}</span>
				{mark}
				{changes !== undefined && <span aria-hidden className={CHANGES_SLOT} />}
			</DropdownMenuItem>
			{changes !== undefined && (
				<DropdownMenuItem
					aria-label={t`Changes in v${number}, ${title}`}
					render={changes}
					className={cn(
						"absolute end-2 top-1/2 h-6 w-auto -translate-y-1/2 border bg-background px-2 text-xs",
						CHANGES_REVEAL,
					)}
				>
					{t`Changes`}
				</DropdownMenuItem>
			)}
		</div>
	);
}

function VersionList({
	project,
	name,
	query,
	drafted,
}: {
	project: string;
	name: string;
	query: string;
	drafted: boolean;
}) {
	const { t } = useLingui();
	const readOnly = useReadOnlyVersion();
	const place = useCurrentPlace();
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const { data } = useQuery(getListNetworkVersionsQueryOptions(project, name));
	if (data === undefined) return null;
	const currentId = network.data?.version_id;
	const latest = data.items.find(({ version_id }) => version_id === currentId);
	const recent = data.items
		.filter(
			(version) =>
				version !== latest &&
				matches(`v${version.version_number} ${version.title}`, query),
		)
		.slice(-8)
		.reverse();
	const changesOf = (version: NetworkVersion) => {
		const pair = changesPair(data.items, version.version_id);
		return pair === null ? undefined : (
			<Link {...changesLink(project, name, pair)} />
		);
	};
	return (
		<>
			{latest && (
				<SwitcherGroup label={t`Current version`}>
					<VersionItem
						version={latest}
						link={<Link {...placeLink(project, name, null, place)} />}
						mark={
							readOnly === null &&
							(drafted ? (
								<span aria-hidden className="size-4 shrink-0" />
							) : (
								<CheckIcon />
							))
						}
					/>
				</SwitcherGroup>
			)}
			{recent.length > 0 ? (
				<SwitcherGroup label={t`Recent`}>
					{recent.map((version) => (
						<VersionItem
							key={version.version_id}
							version={version}
							link={
								<Link
									{...placeLink(project, name, version.version_id, place)}
								/>
							}
							changes={changesOf(version)}
							mark={
								version.version_id === readOnly?.version_id && (
									<span className="text-xs text-muted-foreground">{t`viewing`}</span>
								)
							}
						/>
					))}
				</SwitcherGroup>
			) : (
				query.trim() !== "" &&
				!(
					latest && matches(`v${latest.version_number} ${latest.title}`, query)
				) && <NoMatch>{t`No versions match “${query.trim()}”`}</NoMatch>
			)}
		</>
	);
}

function DraftBlock({
	project,
	name,
	number,
	count,
	staleLine,
}: {
	project: string;
	name: string;
	// Undefined only while a stale draft's newer version is read.
	number: string | undefined;
	count: number;
	// While the draft is stale, what its changes rest on.
	staleLine?: string;
}) {
	const { t } = useLingui();
	const reads = useDraftAccess() === "reader";
	const title =
		staleLine === undefined
			? t`${plural(count, {
					one: "Draft · # unsaved change",
					other: "Draft · # unsaved changes",
				})}`
			: staleLine;
	return (
		<>
			<div className="rounded-lg bg-background p-1">
				<div className="flex min-h-9 items-center gap-2.5 px-2 text-sm font-medium text-foreground">
					<span
						aria-hidden
						className={cn(
							"size-1.5 shrink-0 rounded-full",
							staleLine === undefined ? "bg-warning" : "bg-destructive",
						)}
					/>
					<span className="min-w-0 flex-1 truncate">
						{title}
						<span
							className={cn(
								"ms-1",
								staleLine === undefined && "font-normal text-muted-foreground",
							)}
						>
							{staleLine === undefined
								? t`· on v${number}`
								: number !== undefined && t`· now v${number}`}
						</span>
					</span>
					<CheckIcon className="size-4 shrink-0" />
				</div>
				{staleLine !== undefined && !reads && (
					<p className="ps-4.5 pe-2 pb-2 text-sm text-muted-foreground">
						{t`Move them to the latest version, or discard them.`}
					</p>
				)}
				<div className="flex items-center gap-1 ps-4.5">
					{reads && (
						<DropdownMenuItem
							onClick={() => void takeOverDraft(project, name)}
							className="h-8 w-auto border bg-card px-2.5"
						>
							{t`Take over`}
						</DropdownMenuItem>
					)}
					{staleLine !== undefined && !reads && (
						<DropdownMenuItem
							onClick={() => useReapplyDraft.getState().open({ project, name })}
							className="h-8 w-auto border bg-card px-2.5"
						>
							{number === undefined
								? t`Move changes to the latest version`
								: t`Move changes to v${number}`}
						</DropdownMenuItem>
					)}
					{!reads && (
						<DropdownMenuItem
							onClick={() => useDiscardDraft.getState().open({ project, name })}
							className="ms-auto h-8 w-auto px-2.5 text-muted-foreground"
						>
							{t`Discard`}
						</DropdownMenuItem>
					)}
				</div>
			</div>
			<DropdownMenuSeparator className="-mx-2 mb-1.5" />
		</>
	);
}

export function VersionBadge({
	project,
	name,
	quiet = false,
	container,
}: {
	project: string;
	name: string;
	// Full view's muted "v6" without a chip; a draft keeps its tint.
	quiet?: boolean;
	container?: RefObject<HTMLElement | null>;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const readOnly = useReadOnlyVersion();
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const keepsHistory = keepsNetworkHistory(capabilities.data);
	const [query, setQuery] = useState("");
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const currentId = network.data?.version_id;
	const current = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, currentId ?? ""),
		enabled: readOnly === null && currentId !== undefined,
	});
	const draft = useDraftRecord(project, name, readOnly === null);
	const staleDraft = useStaleDraft(project, name, readOnly === null);
	const stale = readOnly === null && staleDraft !== undefined;
	const words = useStaleWords(
		project,
		name,
		stale ? staleDraft.record : undefined,
		staleDraft?.target,
	);
	const number = readOnly?.version_number ?? current.data?.version_number;
	const locked = readOnly !== null && keepsHistory;
	// A stale draft's chip is drawn without the number, so Move changes and Discard stay
	// within reach while the version cannot be read.
	if (number === undefined && !stale) return null;
	const shown = number === undefined ? undefined : i18n.number(number);
	const count = changeCount(draft);
	// A draft's chip names the draft instead.
	const title =
		(locked
			? readOnly.title
			: readOnly === null && !stale && count === 0
				? current.data?.title
				: undefined) || undefined;
	const changes = t`${plural(count, { one: "# change", other: "# changes" })}`;
	const compact = i18n.number(count, { notation: "compact" });
	// From 1,000 the badge reads "5.2k changes"; its tooltip holds the count.
	const short =
		count >= 1000
			? t`${plural(count, { one: `${compact} change`, other: `${compact} changes` })}`
			: changes;
	const staleOn =
		stale && words.on !== undefined ? i18n.number(words.on) : undefined;
	const draftedOn = stale ? staleOn : shown;
	const staleLine = !words.oneBase
		? words.behind
		: staleOn === undefined
			? t`${plural(count, {
					one: "# change drafted on an earlier version",
					other: "# changes drafted on an earlier version",
				})}`
			: t`${plural(count, {
					one: `# change drafted on v${staleOn}`,
					other: `# changes drafted on v${staleOn}`,
				})}`;
	const plain = count === 0 && !stale;
	const chip =
		quiet && plain
			? t`V${shown}`
			: title !== undefined
				? t`V${shown} · ${title}`
				: stale
					? staleOn === undefined
						? t`Draft behind`
						: t`V${staleOn} · Draft behind`
					: count > 0
						? t`V${shown} · Draft · ${short}`
						: t`V${shown}`;

	return (
		<Switcher
			id={VERSION_CHIP_ID}
			// Starts with the chip's text, so a voice command naming what it shows reaches it.
			label={
				locked
					? t`${chip}, read-only, open versions`
					: t`${chip}, open versions`
			}
			title={
				title ??
				(count < 1000
					? undefined
					: draftedOn === undefined
						? t`${changes} on an earlier version`
						: t`${changes} on v${draftedOn}`)
			}
			container={container}
			className={cn(
				"ms-1.5 h-7 shrink-0 ps-2.5 pe-2 font-medium",
				quiet && "ms-0 h-6 gap-1 ps-1.5 pe-1 text-sm",
				quiet && plain
					? "text-muted-foreground"
					: stale
						? "border border-destructive/30 bg-destructive/10 text-destructive hover:bg-destructive/20 hover:text-destructive aria-expanded:bg-destructive/20 aria-expanded:text-destructive"
						: count > 0
							? "border border-warning/30 bg-warning/10 text-warning-text hover:bg-warning/20 hover:text-warning-text aria-expanded:bg-warning/20 aria-expanded:text-warning-text"
							: "bg-foreground/5 text-foreground hover:bg-foreground/10 aria-expanded:bg-foreground/10",
			)}
			trigger={
				<>
					{locked && <LockIcon className="size-3.5 shrink-0" />}
					<span className="min-w-0 max-w-60 truncate">{chip}</span>
					<ChevronDownIcon
						className={cn(
							"size-4 shrink-0",
							quiet && "size-3",
							count === 0 && !quiet && "text-foreground-secondary",
						)}
					/>
				</>
			}
			search={keepsHistory ? t`Filter versions` : undefined}
			query={{ value: query, onValueChange: setQuery }}
			onIntent={
				keepsHistory
					? () =>
							void queryClient
								.query(getListNetworkVersionsQueryOptions(project, name))
								.catch(() => {})
					: undefined
			}
			lead={
				(count > 0 || stale) && (
					<DraftBlock
						project={project}
						name={name}
						number={shown}
						count={count}
						staleLine={stale ? staleLine : undefined}
					/>
				)
			}
			footer={[
				...(keepsHistory
					? [
							{
								label: t`Open History`,
								Icon: HistoryIcon,
								link: (
									<Link
										to="/projects/$project/networks/$name/versions"
										params={{ project, name }}
										search={readOnly ? { version: readOnly.version_id } : {}}
									/>
								),
							},
						]
					: []),
				{
					label: t`Make a copy…`,
					Icon: CopyIcon,
					link: null,
					onSelect: () =>
						useMakeCopy
							.getState()
							.open({ project, name, versionId: readOnly?.version_id }),
				},
			]}
		>
			{keepsHistory ? (
				<VersionList
					project={project}
					name={name}
					query={query}
					drafted={count > 0 || stale}
				/>
			) : undefined}
		</Switcher>
	);
}

function WorkflowVersionList({
	project,
	name,
	query,
}: {
	project: string;
	name: string;
	query: string;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const relative = useRelativeTime();
	const view = useWorkflowView();
	const viewing = view.kind === "version" ? view.versionId : undefined;
	const kept = useMatch({
		from: "/_shell/projects/$project/workflows/$workflow",
		shouldThrow: false,
	})?.search;
	const stored = useQuery({
		...storedWorkflowQueryOptions(project, name),
		staleTime: "static",
	}).data;
	const versions = useQuery(getListWorkflowVersionsQueryOptions(project, name));
	const head = versions.data?.items.at(-1)?.version_id;
	const storedId = stored?.version.version_id;
	// The list holds a version newer than the cached workflow, which the editor and the
	// links below take as the latest, so it is read again first.
	const isBehind =
		storedId !== undefined &&
		head !== storedId &&
		versions.data?.items.some((each) => each.version_id === storedId) === true;
	const readHead = async (signal: AbortSignal) => {
		const key = getGetWorkflowQueryKey(project, name);
		// A read under way may have started before the newer version was saved.
		await queryClient.cancelQueries({ queryKey: key, exact: true });
		// Not through the cache's own read, which another write's re-read cancels, and a
		// cancelled read settles with the older version cached.
		queryClient.setQueryData<StoredWorkflow>(
			key,
			await inOrder(() => getWorkflow(project, name, undefined, { signal })),
		);
		return null;
	};
	const reread = useQuery({
		queryKey: ["workflow-behind", project, name, head],
		queryFn: ({ signal }) => readHead(signal),
		enabled: isBehind,
	});
	// A list read that began before a save joins the save's re-read, and settles without it.
	const isUnlisted =
		storedId !== undefined &&
		versions.data !== undefined &&
		!versions.isFetching &&
		!versions.data.items.some((each) => each.version_id === storedId);
	// Still unlisted once read again, the workflow was renamed away or made again.
	const unlisted = useQuery({
		queryKey: ["workflow-unlisted", project, name, storedId],
		queryFn: async ({ signal }) => {
			const { queryKey } = getListWorkflowVersionsQueryOptions(project, name);
			await queryClient.invalidateQueries({ queryKey });
			const isListed = queryClient
				.getQueryData(queryKey)
				?.items.some((each) => each.version_id === storedId);
			return isListed === false ? readHead(signal) : null;
		},
		enabled: isUnlisted,
		staleTime: "static",
	});
	const failed =
		versions.data === undefined
			? versions
			: isBehind
				? reread
				: isUnlisted && unlisted;
	if (failed !== false && failed.isError)
		return (
			<div className="flex flex-col items-center gap-2 px-3 py-4 text-center">
				<p className="text-sm font-medium">{t`Could not load the versions.`}</p>
				<Button
					variant="outline"
					size="sm"
					onClick={() => void failed.refetch()}
				>
					{t`Try again`}
				</Button>
			</div>
		);
	if (versions.data === undefined || (isBehind && reread.isFetching))
		return (
			<div className="flex flex-col gap-3 px-3 py-3">
				<Skeleton className="h-4 w-4/5" />
				<Skeleton className="h-4 w-1/2" />
			</div>
		);
	const items = versions.data.items;
	const latestId = isBehind ? head : (storedId ?? head);
	const numberOf = new Map(
		items.map((each) => [each.version_id, each.version_number]),
	);
	const noteOf = (version: (typeof items)[number]) => {
		const from =
			version.restored_from === null
				? undefined
				: numberOf.get(version.restored_from);
		const restored =
			from === undefined ? undefined : t`from v${i18n.number(from)}`;
		if (version.version_id === latestId)
			return restored === undefined ? t`Latest` : t`Latest · ${restored}`;
		if (restored !== undefined) return restored;
		if (version.copied_from !== null) {
			const source = version.copied_from.workflow;
			return t`copy of ${source}`;
		}
		return "";
	};
	const listed = [...items]
		.reverse()
		.filter((version) =>
			matches(`v${version.version_number} ${noteOf(version)}`, query),
		);
	if (listed.length === 0)
		return <NoMatch>{t`No versions match “${query.trim()}”`}</NoMatch>;
	return (
		<>
			{listed.map((version) => {
				const isLatest = version.version_id === latestId;
				const isUnread = isLatest && version.version_id !== storedId;
				const number = i18n.number(version.version_number);
				const time = relative(version.created_at);
				const { author } = version;
				return (
					<DropdownMenuItem
						key={version.version_id}
						disabled={isUnread}
						render={
							isUnread ? undefined : (
								<Link
									to="/projects/$project/workflows/$workflow"
									params={{ project, workflow: name }}
									search={{
										tab: kept?.tab,
										step: kept?.step,
										version: isLatest ? undefined : version.version_id,
									}}
								/>
							)
						}
					>
						<span
							className={cn(
								"w-7 shrink-0 text-sm font-medium tabular-nums",
								isLatest ? "text-brand" : "text-foreground-secondary",
							)}
						>
							{t`v${number}`}
						</span>
						<span className="min-w-0 flex-1 truncate">{noteOf(version)}</span>
						{version.version_id === viewing && (
							<span className="text-xs text-muted-foreground">{t`viewing`}</span>
						)}
						<span className="shrink-0 text-xs text-muted-foreground">
							{author === null ? time : t`${time} · ${author}`}
						</span>
						{isLatest && viewing === undefined && <CheckIcon />}
					</DropdownMenuItem>
				);
			})}
		</>
	);
}

export function WorkflowVersionBadge({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const [query, setQuery] = useState("");
	const capabilities = useQuery(getGetCapabilitiesQueryOptions());
	const opens = useMatch({
		from: "/_shell/projects/$project/workflows/$workflow",
		shouldThrow: false,
	})?.context.opens;
	const view = useWorkflowView();
	const isShown = workflowsAvailable(capabilities.data) && opens === "stored";
	const stored = useQuery({
		...storedWorkflowQueryOptions(project, name),
		staleTime: "static",
		enabled: isShown,
	}).data;
	if (!isShown || stored === undefined) return null;
	const locked = view.kind === "version";
	const viewed = locked
		? view.stored?.version.version_number
		: stored.version.version_number;
	const chip =
		viewed !== undefined
			? t`V${i18n.number(viewed)}`
			: locked && view.isError
				? t`Earlier version`
				: t`V…`;
	return (
		<Switcher
			label={
				locked
					? t`${chip}, read-only, open versions`
					: t`${chip}, open versions`
			}
			className="ms-1.5 h-7 shrink-0 bg-foreground/5 ps-2.5 pe-2 font-medium text-foreground hover:bg-foreground/10 aria-expanded:bg-foreground/10"
			trigger={
				<>
					{locked && <LockIcon className="size-3.5 shrink-0" />}
					<span className="min-w-0 max-w-60 truncate">{chip}</span>
					<ChevronDownIcon className="size-4 shrink-0 text-foreground-secondary" />
				</>
			}
			search={t`Find a version`}
			query={{ value: query, onValueChange: setQuery }}
			onIntent={() =>
				void queryClient
					.query(getListWorkflowVersionsQueryOptions(project, name))
					.catch(() => {})
			}
			footer={[]}
		>
			<WorkflowVersionList project={project} name={name} query={query} />
		</Switcher>
	);
}
