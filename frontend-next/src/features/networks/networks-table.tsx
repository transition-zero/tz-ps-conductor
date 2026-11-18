import { useLingui } from "@lingui/react/macro";
import { Link, useNavigate } from "@tanstack/react-router";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import type { NetworkSummaryStatus } from "@tz-ps-conductor/sdk/generated/model/networkSummaryStatus";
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
import { useRelativeTime } from "@/lib/relative-time";
import { Skeleton } from "@/ui/skeleton";

type Cell<TValue = unknown> = DataGridCellProps<NetworkSummary, TValue>;

const PLAIN = { sortable: false, resizable: false, suppressMovable: true };
type Cycle = Pick<DataGridColumn<NetworkSummary>, "sortingOrder">;
const FIRST_UP: Cycle = { sortingOrder: ["asc", "desc", null] };
const FIRST_DOWN: Cycle = { sortingOrder: ["desc", "asc", null] };

const SOLVE_RANK: Record<NetworkSummaryStatus, number> = {
	succeeded: 0,
	failed: 1,
	invalid: 1,
	infeasible: 1,
	not_run: 2,
};

function bySolve(
	a: NetworkSummary,
	b: NetworkSummary,
	_nodeA: unknown,
	_nodeB: unknown,
	descending: boolean,
) {
	const unsolved =
		Number(a.status === "not_run") - Number(b.status === "not_run");
	if (unsolved !== 0) return descending ? -unsolved : unsolved;
	return SOLVE_RANK[a.status] - SOLVE_RANK[b.status];
}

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
	noRows,
	onSelectionChange,
	ref,
}: {
	networks: NetworkSummary[];
	showProject?: boolean;
	sort?: DataGridSort | null;
	onSortChange?: (sort: DataGridSort | null) => void;
	noRows?: ReactNode;
	onSelectionChange?: (networks: NetworkSummary[]) => void;
	ref?: Ref<DataGridHandle>;
}) {
	const { t, i18n } = useLingui();
	const navigate = useNavigate();
	const sortable = onSortChange !== undefined;
	const columns = useMemo<DataGridColumn<NetworkSummary>[]>(() => {
		const up = { sortable, ...FIRST_UP };
		const down = { sortable, ...FIRST_DOWN };
		const count = (type: string, headerName: string) => ({
			...PLAIN,
			...down,
			colId: type,
			headerName,
			numeric: true,
			width: 110,
			valueGetter: ({ data }: { data?: NetworkSummary }) =>
				data?.component_counts[type] ?? 0,
			cellRenderer: CountCell,
		});
		return [
			{
				...PLAIN,
				...up,
				field: "name",
				headerName: t`Name`,
				flex: 2,
				comparator: byName,
				cellRenderer: NameCell,
			},
			{
				...PLAIN,
				field: "project",
				headerName: t`Project`,
				flex: 1,
				hide: !showProject,
				cellRenderer: ProjectCell,
			},
			count("buses", t`Buses`),
			count("lines", t`Lines`),
			count("generators", t`Generators`),
			{
				...PLAIN,
				...down,
				field: "snapshot_count",
				headerName: t`Snapshots`,
				numeric: true,
				width: 110,
				valueFormatter: ({ value }) => i18n.number(value),
			},
			{
				...PLAIN,
				...up,
				colId: "last_solve",
				headerName: t`Last solve`,
				width: 140,
				valueGetter: ({ data }) => data,
				comparator: bySolve,
				cellRenderer: LastSolveCell,
			},
			{
				...PLAIN,
				...down,
				field: "updated_at",
				comparator: byTime,
				headerName: t`Updated`,
				width: 150,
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
	}, [t, i18n, showProject, sortable]);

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
			sortOnClient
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

export function NetworksTableSkeleton() {
	return (
		<div className="overflow-hidden rounded-xl border bg-card">
			{PLACEHOLDERS.map((key) => (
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
