import { useLingui } from "@lingui/react/macro";
import { Link, useNavigate } from "@tanstack/react-router";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import { type ReactNode, type Ref, useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
	type DataGridSort,
} from "@/components/data-grid";
import { LastSolve } from "@/features/networks/last-solve";
import { NetworkMenu } from "@/features/networks/network-menu";
import { useLastSolveWords } from "@/features/networks/use-last-solve-words";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/ui/skeleton";

type Cell<TValue = unknown> = DataGridCellProps<NetworkSummary, TValue>;

const PLAIN = { sortable: false, resizable: false, suppressMovable: true };
type Cycle = Pick<DataGridColumn<NetworkSummary>, "sortingOrder">;
const SORTS: Cycle = { sortingOrder: ["asc", "desc", null] };
const FIRST_DOWN: Cycle = { sortingOrder: ["desc", "asc", null] };

const byName = (a: string, b: string) => a.localeCompare(b);
const byTime = (a: string, b: string) => Date.parse(a) - Date.parse(b);

const networkId = (network: NetworkSummary) =>
	`${network.project}/${network.name}`;

function NameCell({ data }: Cell) {
	if (!data) return null;
	return (
		<Link
			to="/projects/$project/networks/$name"
			params={{ project: data.project, name: data.name }}
			className="font-medium hover:underline"
		>
			{data.name}
		</Link>
	);
}

function ProjectCell({ value }: Cell<string>) {
	if (!value) return null;
	return <span className="text-foreground-secondary">{value}</span>;
}

function CountCell({ data, value, column }: Cell<number>) {
	const { t, i18n } = useLingui();
	const type = column?.getColId();
	if (!data || !type) return null;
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

function ActionsCell({ data }: Cell) {
	return data ? <NetworkMenu network={data} /> : null;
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
	const columns = useMemo<DataGridColumn<NetworkSummary>[]>(() => {
		const sorts = { sortable: sortable && !serverSort, ...SORTS };
		const count = (type: string, headerName: string, width: number) => ({
			...PLAIN,
			...sorts,
			colId: type,
			headerName,
			numeric: true,
			width,
			minWidth: width,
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
				flex: 1,
				comparator: byName,
				cellRenderer: NameCell,
			},
			{
				...PLAIN,
				sortable: sortable && serverSort,
				...SORTS,
				field: "project",
				headerName: t`Project`,
				width: 236,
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
				width: 116,
				valueFormatter: ({ value }) => i18n.number(value),
			},
			{
				...PLAIN,
				...sorts,
				colId: "last_solve",
				headerName: t`Last solve`,
				width: 130,
				valueGetter: ({ data }) => data,
				comparator: (a: NetworkSummary, b: NetworkSummary) =>
					words[a.status].localeCompare(words[b.status]),
				cellRenderer: LastSolveCell,
			},
			{
				...PLAIN,
				...(serverSort ? { sortable, ...FIRST_DOWN } : sorts),
				field: "updated_at",
				comparator: byTime,
				headerName: t`Updated`,
				width: 120,
				cellRenderer: UpdatedCell,
			},
			{
				...PLAIN,
				colId: "actions",
				headerName: "",
				width: 48,
				minWidth: 48,
				cellClass: "flex items-center justify-center px-0!",
				cellRenderer: ActionsCell,
			},
		];
	}, [t, i18n, words, showProject, sortable, serverSort]);

	return (
		<DataGrid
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
		<div className={cn("overflow-hidden rounded-xl border bg-card", className)}>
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
