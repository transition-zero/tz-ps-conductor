import { XIcon } from "@phosphor-icons/react";
import {
	type QueryClient,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import {
	getGetNetworkQueryKey,
	getGetNetworkSuspenseQueryOptions,
	getListNetworkVersionsQueryKey,
	getListNetworkVersionsSuspenseQueryOptions,
	getNetwork,
	listNetworkVersions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { cn } from "cn";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	capabilitiesQueryOptions,
	loadCapabilities,
} from "#/features/capabilities/capabilities";
import { HistoryNote } from "#/features/capabilities/history-note";
import { NetworkStatus } from "#/features/networks/network-status";
import { SaveAsNetworkButton } from "#/features/networks/save-as-network-dialog";
import { formatMoment } from "#/features/runs/run-format";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { fetchFresh } from "#/lib/fetch-fresh";
import { plural } from "#/lib/format-number";
import { shortId } from "#/lib/short-id";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import { Checkbox } from "#/ui/components/checkbox";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Skeleton } from "#/ui/components/skeleton";
import { compareLink } from "./compare-sections";
import { buildHistory, type HistoryRow } from "./history";
import { HistoryGutter } from "./history-gutter";
import { RestoreVersionDialog } from "./restore-dialog";
import { versionBodyQueryOptions } from "./version-body";
import { versionLabel } from "./version-label";
import { VersionLink } from "./version-link";
import { VersionSummary } from "./version-summary";

const PANEL_ID = "version-summary";

const toggleId = (versionId: string) => `version-summary-${versionId}`;

export async function loadVersionsPage(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	try {
		await Promise.all([
			fetchFresh(queryClient, getGetNetworkQueryKey(project, name), () =>
				getNetwork(project, name),
			),
			fetchFresh(
				queryClient,
				getListNetworkVersionsQueryKey(project, name),
				() => listNetworkVersions(project, name),
			),
			loadCapabilities(queryClient),
		]);
	} catch (error) {
		throw notFoundFrom(error, { project, network: name });
	}
}

export function VersionsPage({
	project,
	name,
}: {
	project: string;
	name: string;
}) {
	const { data: network } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, name),
	);
	const { data: versions } = useSuspenseQuery(
		getListNetworkVersionsSuspenseQueryOptions(project, name),
	);
	const {
		data: { network_history: networkHistory },
	} = useSuspenseQuery(capabilitiesQueryOptions());
	const keepsHistory = networkHistory.is_available;
	const navigate = useNavigate();
	const [selected, setSelected] = useState<string[]>([]);
	const [restoring, setRestoring] = useState<NetworkVersion>();
	const [shownId, setShownId] = useState<string>();
	const history = buildHistory(versions.items, network.version_id);
	const current = history.rows.find((row) => row.current);
	const shown = history.rows.find((row) => row.version.version_id === shownId);

	const compare = (from: string, to: string) =>
		void navigate(compareLink(project, name, { from, to }));
	const compareSelected = () => {
		const [newer, older] = history.rows
			.filter((row) => selected.includes(row.version.version_id))
			.map((row) => row.version.version_id);
		if (newer !== undefined && older !== undefined) {
			compare(older, newer);
		}
	};
	const actionsOf = (row: HistoryRow) => ({
		onCompareWithCurrent:
			current === undefined || row.current
				? undefined
				: () => compare(row.version.version_id, current.version.version_id),
		onRestore: row.current ? undefined : () => setRestoring(row.version),
	});
	const toggle = (id: string, checked: boolean) =>
		setSelected((previous) =>
			checked
				? [...previous, id]
				: previous.filter((selectedId) => selectedId !== id),
		);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading className="grow">
					<PageHeaderTitle>Versions</PageHeaderTitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name }}
							className="text-link"
						>
							{name}
						</Link>
						<span aria-hidden>·</span>
						<span>{plural(versions.items.length, "version")}</span>
						{current !== undefined && keepsHistory && (
							<>
								<span aria-hidden>·</span>
								<span>current v{current.version.version_number}</span>
							</>
						)}
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<Button disabled={selected.length !== 2} onClick={compareSelected}>
						Compare 2 selected
					</Button>
				</PageHeaderActions>
			</PageHeader>
			{!keepsHistory && (
				<HistoryNote history={networkHistory}>
					This storage keeps only the current version.
				</HistoryNote>
			)}
			<div className="flex items-start gap-4">
				<ul
					aria-label="Versions"
					className="min-w-0 flex-1 rounded-lg border bg-card"
				>
					{history.rows.map((row) => (
						<VersionRow
							key={row.version.version_id}
							project={project}
							name={name}
							row={row}
							laneCount={history.laneCount}
							keepsHistory={keepsHistory}
							checked={selected.includes(row.version.version_id)}
							onCheckedChange={(checked) =>
								toggle(row.version.version_id, checked)
							}
							{...actionsOf(row)}
							shown={row.version.version_id === shownId}
							compact={shown !== undefined}
							onShow={() =>
								setShownId(
									row.version.version_id === shownId
										? undefined
										: row.version.version_id,
								)
							}
						/>
					))}
				</ul>
				{shown !== undefined && (
					<VersionPanel
						key={shown.version.version_id}
						project={project}
						name={name}
						version={shown.version}
						keepsHistory={keepsHistory}
						onClose={() => {
							setShownId(undefined);
							document
								.getElementById(toggleId(shown.version.version_id))
								?.focus();
						}}
					>
						<VersionActions
							project={project}
							name={name}
							versionId={shown.version.version_id}
							{...actionsOf(shown)}
						/>
					</VersionPanel>
				)}
			</div>
			{restoring !== undefined && (
				<RestoreVersionDialog
					project={project}
					name={name}
					version={restoring}
					onClose={() => setRestoring(undefined)}
					onCompare={
						current === undefined
							? undefined
							: () => compare(restoring.version_id, current.version.version_id)
					}
				/>
			)}
		</PageBody>
	);
}

function VersionRow({
	project,
	name,
	row,
	laneCount,
	keepsHistory,
	checked,
	onCheckedChange,
	onCompareWithCurrent,
	onRestore,
	shown,
	compact,
	onShow,
}: {
	project: string;
	name: string;
	row: HistoryRow;
	laneCount: number;
	keepsHistory: boolean;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	onCompareWithCurrent: (() => void) | undefined;
	onRestore: (() => void) | undefined;
	shown: boolean;
	compact: boolean;
	onShow: () => void;
}) {
	const { version } = row;
	const runId = version.authoring_run_id;
	const label = versionLabel(version, keepsHistory);
	return (
		<li
			data-version-id={version.version_id}
			data-lane={row.lane}
			aria-current={row.current ? "true" : undefined}
			className={cn(
				"group flex h-14 items-center gap-3 pl-4 first:rounded-t-lg last:rounded-b-lg",
				row.current && "bg-primary/5",
				shown && "bg-muted",
			)}
		>
			<Checkbox
				aria-label={`Select ${label}`}
				checked={checked}
				onCheckedChange={onCheckedChange}
			/>
			<HistoryGutter row={row} laneCount={laneCount} />
			<div className="flex h-full min-w-0 flex-1 items-center gap-3 border-b pr-4 group-last:border-b-0">
				{keepsHistory && (
					<VersionLink
						version={{ project, network: name, version: version.version_id }}
						aria-label={`Open ${label}`}
						className="w-10 shrink-0 font-medium hover:underline"
					>
						v{version.version_number}
					</VersionLink>
				)}
				<div className="flex min-w-0 flex-1 flex-col">
					<span className="flex min-w-0 items-center gap-2">
						<button
							type="button"
							id={toggleId(version.version_id)}
							aria-label={`Show ${label}`}
							aria-expanded={shown}
							aria-controls={shown ? PANEL_ID : undefined}
							onClick={onShow}
							className={cn(
								"truncate text-start hover:underline",
								shown && "font-medium",
							)}
						>
							{keepsHistory ? version.title : label}
						</button>
						{row.current && <Badge variant="secondary">current</Badge>}
					</span>
					{(runId != null || row.overtaken) && (
						<span className="truncate text-muted-foreground text-xs">
							{runId != null && (
								<>
									<Link
										to="/runs/$id"
										params={{ id: runId }}
										className="hover:underline"
									>
										run {shortId(runId)}
									</Link>
									{row.parentNumber !== undefined &&
										` · from v${row.parentNumber}`}
								</>
							)}
							{row.overtaken && `${runId != null ? " · " : ""}overtaken`}
						</span>
					)}
					{row.restoredFrom !== undefined && (
						<span className="truncate text-muted-foreground text-xs">
							restored from {row.restoredFrom}
						</span>
					)}
				</div>
				<NetworkStatus status={version.status} />
				<span className="w-36 shrink-0 text-muted-foreground text-xs tabular-nums">
					{formatMoment(version.created_at)}
				</span>
				{!compact && (
					<VersionActions
						project={project}
						name={name}
						versionId={version.version_id}
						onCompareWithCurrent={onCompareWithCurrent}
						onRestore={onRestore}
						className="w-72 justify-end"
					/>
				)}
			</div>
		</li>
	);
}

function VersionActions({
	project,
	name,
	versionId,
	onCompareWithCurrent,
	onRestore,
	className,
}: {
	project: string;
	name: string;
	versionId: string;
	onCompareWithCurrent: (() => void) | undefined;
	onRestore: (() => void) | undefined;
	className?: string;
}) {
	return (
		<span className={cn("flex shrink-0 flex-nowrap gap-2", className)}>
			{onCompareWithCurrent !== undefined && (
				<Button
					variant="outline"
					size="sm"
					title="Compare with current"
					onClick={onCompareWithCurrent}
				>
					Compare
				</Button>
			)}
			<SaveAsNetworkButton
				project={project}
				name={name}
				versionId={versionId}
				size="sm"
			>
				Save as…
			</SaveAsNetworkButton>
			{onRestore !== undefined && (
				<Button variant="outline" size="sm" onClick={onRestore}>
					Restore…
				</Button>
			)}
		</span>
	);
}

function VersionPanel({
	project,
	name,
	version,
	keepsHistory,
	onClose,
	children,
}: {
	project: string;
	name: string;
	version: NetworkVersion;
	keepsHistory: boolean;
	onClose: () => void;
	children: ReactNode;
}) {
	const body = useQuery(
		versionBodyQueryOptions({
			project,
			network: name,
			version: version.version_id,
		}),
	);
	const heading = useRef<HTMLHeadingElement>(null);
	useEffect(() => {
		heading.current?.focus();
	}, []);
	return (
		<aside
			id={PANEL_ID}
			aria-label="Version summary"
			onKeyDown={(event) => {
				if (event.key === "Escape") {
					onClose();
				}
			}}
			className="sticky top-0 flex w-96 shrink-0 flex-col gap-3 rounded-lg border bg-card p-4"
		>
			<div className="flex items-start justify-between gap-2">
				<h2
					ref={heading}
					tabIndex={-1}
					className="min-w-0 font-medium outline-none"
				>
					{versionLabel(version, keepsHistory)}
				</h2>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="Close"
					onClick={onClose}
				>
					<XIcon />
				</Button>
			</div>
			{body.isPending ? (
				<Skeleton className="h-16 w-full" />
			) : body.isError ? (
				<p className="text-muted-foreground text-sm">
					Could not read this version.
				</p>
			) : (
				<VersionSummary network={body.data} runId={version.authoring_run_id} />
			)}
			{children}
		</aside>
	);
}
