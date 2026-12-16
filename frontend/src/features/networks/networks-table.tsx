import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, type Ref, useMemo, useState } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
	type DataGridSort,
} from "@/components/data-grid";
import { OverflowTooltip } from "@/components/overflow-tooltip";
import { LastSolve } from "@/features/networks/last-solve";
import { NetworkMenu } from "@/features/networks/network-menu";
import { QuickLook } from "@/features/networks/quick-look";
import { useLastSolveWords } from "@/features/networks/use-last-solve-words";
import { readLastSolve } from "@/features/networks/utils";
import type { UsageEvents } from "@/features/product-tips/events";
import { trackGrid } from "@/features/product-tips/grid-usage";
import { track } from "@/features/product-tips/track";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { InfoIcon } from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";

type Cell<TValue = unknown> = DataGridCellProps<NetworkSummary, TValue>;

const PLAIN = { sortable: false, suppressMovable: true };
type Cycle = Pick<DataGridColumn<NetworkSummary>, "sortingOrder">;
const SORTS: Cycle = { sortingOrder: ["asc", "desc", null] };
const FIRST_DOWN: Cycle = { sortingOrder: ["desc", "asc", null] };

const fill = (width: number) => ({ initialFlex: width, minWidth: width });

const byName = (a: string, b: string) => a.localeCompare(b);
const byTime = (a: string, b: string) => Date.parse(a) - Date.parse(b);

const networkId = (network: NetworkSummary) =>
	`${network.project}/${network.name}`;

type QuickLookCell = Cell & {
	onQuickLook: (
		network: NetworkSummary,
		from: UsageEvents["preview_opened"]["from"],
	) => void;
};

function NameCell({ data, onQuickLook }: QuickLookCell) {
	const { t } = useLingui();
	if (!data) return null;
	return (
		<div className="flex min-w-0 items-center gap-2.5">
			<OverflowTooltip
				text={data.name}
				render={
					<Link
						to="/projects/$project/networks/$name"
						params={{ project: data.project, name: data.name }}
						className="truncate font-medium hover:underline"
					/>
				}
			/>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label={t`Quick look at ${data.name}`}
				title={t`Quick look`}
				onClick={() => onQuickLook(data, "button")}
				className="text-foreground-faint opacity-0 focus-visible:opacity-100 in-[.ag-row-hover]:opacity-100"
			>
				<InfoIcon className="size-3.5" />
			</Button>
		</div>
	);
}

function ProjectCell({ value }: Cell<string>) {
	if (!value) return null;
	return <span className="text-foreground-secondary">{value}</span>;
}

function CountCell({ data, value, column }: Cell<number>) {
	const { t, i18n } = useLingui();
	const type = column?.getColId();
	const declared = useQuery({
		...getListFrameworkComponentTypesQueryOptions(data?.framework ?? ""),
		enabled: data !== undefined,
		select: ({ items }) => items.some(({ url_token }) => url_token === type),
	});
	if (!data || !type) return null;
	if (!declared.data && !(type in data.component_counts)) {
		return i18n.number(value ?? 0);
	}
	const titles: Record<string, string> = {
		buses: t`Open buses`,
		lines: t`Open lines`,
		generators: t`Open generators`,
	};
	return (
		<Link
			to="/projects/$project/networks/$name/components/$type"
			params={{ project: data.project, name: data.name, type }}
			title={titles[type]}
			className="-mx-2 inline-block rounded-md px-2 py-1 align-middle leading-5 underline-offset-2 hover:bg-accent hover:underline"
		>
			{i18n.number(value ?? 0)}
		</Link>
	);
}

function ActionsCell({ data, onQuickLook }: QuickLookCell) {
	return data ? (
		<NetworkMenu
			network={data}
			onQuickLook={() => onQuickLook(data, "row_menu")}
		/>
	) : null;
}

function LastSolveCell({ data }: Cell) {
	return data ? <LastSolve network={data} /> : null;
}

function UpdatedCell({ value }: Cell<string>) {
	const relative = useRelativeTime();
	return value ? (
		<span className="text-muted-foreground">{relative(value)}</span>
	) : null;
}

export function NetworksTable({
	networks,
	showProject = true,
	sort,
	onSortChange,
	serverSort = false,
	noRows,
	onSelectionChange,
	ref,
}: {
	networks: NetworkSummary[];
	showProject?: boolean;
	sort?: DataGridSort | null;
	onSortChange?: (sort: DataGridSort | null) => void;
	serverSort?: boolean;
	noRows?: ReactNode;
	onSelectionChange?: (networks: NetworkSummary[]) => void;
	ref?: Ref<DataGridHandle>;
}) {
	const { t, i18n } = useLingui();
	const words = useLastSolveWords();
	const navigate = useNavigate();
	const sortable = onSortChange !== undefined;
	const [look, setLook] = useState<{
		network: NetworkSummary;
		open: boolean;
	}>();
	const columns = useMemo<DataGridColumn<NetworkSummary>[]>(() => {
		const sorts = { sortable: sortable && !serverSort, ...SORTS };
		const onQuickLook: QuickLookCell["onQuickLook"] = (network, from) => {
			track("preview_opened", { what: "network_quick_look", from });
			setLook({ network, open: true });
		};
		const count = (type: string, headerName: string, width: number) => ({
			...PLAIN,
			...sorts,
			colId: type,
			headerName,
			numeric: true,
			...fill(width),
			valueGetter: ({ data }: { data?: NetworkSummary }) =>
				data?.component_counts[type] ?? 0,
			cellRenderer: CountCell,
		});
		return [
			{
				...PLAIN,
				sortable,
				...SORTS,
				field: "name",
				headerName: t`Name`,
				initialFlex: 245,
				minWidth: 180,
				comparator: byName,
				cellRenderer: (props: Cell) => (
					<NameCell {...props} onQuickLook={onQuickLook} />
				),
			},
			{
				...PLAIN,
				sortable: sortable && serverSort,
				...SORTS,
				field: "project",
				headerName: t`Project`,
				initialWidth: 220,
				hide: !showProject,
				cellRenderer: ProjectCell,
			},
			count("buses", t`Buses`, 90),
			count("lines", t`Lines`, 90),
			count("generators", t`Generators`, 120),
			{
				...PLAIN,
				...sorts,
				field: "snapshot_count",
				headerName: t`Snapshots`,
				numeric: true,
				...fill(116),
				valueFormatter: ({ value }) => i18n.number(value),
			},
			{
				...PLAIN,
				...sorts,
				colId: "last_solve",
				headerName: t`Last solve`,
				...fill(130),
				valueGetter: ({ data }) => data,
				comparator: (a: NetworkSummary, b: NetworkSummary) =>
					words[readLastSolve(a)].localeCompare(words[readLastSolve(b)]),
				cellRenderer: LastSolveCell,
			},
			{
				...PLAIN,
				...(serverSort ? { sortable, ...FIRST_DOWN } : sorts),
				field: "updated_at",
				comparator: byTime,
				headerName: t`Updated`,
				...fill(120),
				cellRenderer: UpdatedCell,
			},
			{
				...PLAIN,
				colId: "actions",
				resizable: false,
				headerName: "",
				width: 48,
				minWidth: 48,
				cellClass: "flex items-center justify-center px-0!",
				cellRenderer: (props: Cell) => (
					<ActionsCell {...props} onQuickLook={onQuickLook} />
				),
			},
		];
	}, [t, i18n, words, showProject, sortable, serverSort]);

	return (
		<>
			<DataGrid
				onUsage={trackGrid("networks")}
				ref={ref}
				onSelectionChange={onSelectionChange}
				aria-label={t`Networks`}
				columns={columns}
				rows={networks}
				rowId={networkId}
				fitRows
				sort={sort}
				sortOnClient={!serverSort}
				onSortChange={onSortChange}
				noRows={noRows}
				onRowOpen={(network) =>
					void navigate({
						to: "/projects/$project/networks/$name",
						params: { project: network.project, name: network.name },
					})
				}
			/>
			<QuickLook
				network={look?.network}
				open={look?.open ?? false}
				onOpenChange={(open) => look && setLook({ ...look, open })}
			/>
		</>
	);
}

const PLACEHOLDERS = Array.from({ length: 6 }, (_, i) => `network-${i}`);

export function NetworksTableSkeleton({
	rows = PLACEHOLDERS.length,
	className,
}: {
	rows?: number;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"overflow-hidden rounded-xl border border-transparent bg-card",
				className,
			)}
		>
			{PLACEHOLDERS.slice(0, rows).map((key) => (
				<div
					key={key}
					className="flex h-12 items-center border-b px-3 last:border-b-0"
				>
					<Skeleton className="h-4 w-full" />
				</div>
			))}
		</div>
	);
}
