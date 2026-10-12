import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { useState } from "react";
import { NetworkStatus } from "#/features/networks/network-status";
import { SaveAsNetworkDialog } from "#/features/networks/save-as-network-dialog";
import { formatMoment } from "#/features/runs/run-format";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { plural } from "#/lib/format-number";
import { shortId } from "#/lib/short-id";
import type { NetworkVersion } from "#/sdk/generated/model/networkVersion";
import {
	getGetNetworkSuspenseQueryOptions,
	getListNetworkVersionsSuspenseQueryOptions,
} from "#/sdk/generated/networks/networks";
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
import { compareLink } from "./compare-sections";
import { buildHistory, type HistoryRow } from "./history";
import { HistoryGutter } from "./history-gutter";
import { RestoreVersionDialog } from "./restore-dialog";
import { versionLabel } from "./version-label";

export async function loadVersionsPage(
	queryClient: QueryClient,
	project: string,
	name: string,
): Promise<void> {
	try {
		await Promise.all([
			queryClient.ensureQueryData(
				getGetNetworkSuspenseQueryOptions(project, name),
			),
			queryClient.ensureQueryData(
				getListNetworkVersionsSuspenseQueryOptions(project, name),
			),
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
	const navigate = useNavigate();
	const [selected, setSelected] = useState<string[]>([]);
	const [restoring, setRestoring] = useState<NetworkVersion>();
	const [copying, setCopying] = useState<string>();
	const history = buildHistory(versions.items, network.version_id);
	const current = history.rows.find((row) => row.current);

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
						{current !== undefined && (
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
			{!versions.keeps_history && (
				<p className="text-muted-foreground text-sm">
					This storage keeps only the current version.
				</p>
			)}
			<ul aria-label="Versions" className="rounded-lg border bg-card">
				{history.rows.map((row) => (
					<VersionRow
						key={row.version.version_id}
						row={row}
						laneCount={history.laneCount}
						checked={selected.includes(row.version.version_id)}
						onCheckedChange={(checked) =>
							toggle(row.version.version_id, checked)
						}
						onCompareWithCurrent={
							current === undefined || row.current
								? undefined
								: () =>
										compare(row.version.version_id, current.version.version_id)
						}
						onSaveAsNetwork={() => setCopying(row.version.version_id)}
						onRestore={
							row.current ? undefined : () => setRestoring(row.version)
						}
					/>
				))}
			</ul>
			<SaveAsNetworkDialog
				project={project}
				name={name}
				versionId={copying}
				open={copying !== undefined}
				onOpenChange={(open) => {
					if (!open) {
						setCopying(undefined);
					}
				}}
			/>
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
	row,
	laneCount,
	checked,
	onCheckedChange,
	onCompareWithCurrent,
	onSaveAsNetwork,
	onRestore,
}: {
	row: HistoryRow;
	laneCount: number;
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
	onCompareWithCurrent: (() => void) | undefined;
	onSaveAsNetwork: () => void;
	onRestore: (() => void) | undefined;
}) {
	const { version } = row;
	const runId = version.authoring_run_id;
	const label = versionLabel(version);
	return (
		<li
			data-version-id={version.version_id}
			data-lane={row.lane}
			aria-current={row.current ? "true" : undefined}
			className={cn(
				"group flex h-14 items-center gap-3 pl-4 first:rounded-t-lg last:rounded-b-lg",
				row.current && "bg-primary/5",
			)}
		>
			<Checkbox
				aria-label={`Select ${label}`}
				checked={checked}
				onCheckedChange={onCheckedChange}
			/>
			<HistoryGutter row={row} laneCount={laneCount} />
			<div className="flex h-full min-w-0 flex-1 items-center gap-3 border-b pr-4 group-last:border-b-0">
				<span className="w-10 shrink-0 font-medium">
					v{version.version_number}
				</span>
				<div className="flex min-w-0 flex-1 flex-col">
					<span className="flex min-w-0 items-center gap-2">
						<span className="truncate">{version.title}</span>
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
				<span className="flex w-96 shrink-0 justify-end gap-2">
					{onCompareWithCurrent !== undefined && (
						<Button variant="outline" size="sm" onClick={onCompareWithCurrent}>
							Compare with current
						</Button>
					)}
					<Button variant="outline" size="sm" onClick={onSaveAsNetwork}>
						Save as new network…
					</Button>
					{onRestore !== undefined && (
						<Button variant="outline" size="sm" onClick={onRestore}>
							Restore…
						</Button>
					)}
				</span>
			</div>
		</li>
	);
}
