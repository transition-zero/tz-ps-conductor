import { useLingui } from "@lingui/react/macro";
import { Link, useNavigate } from "@tanstack/react-router";
import type { NetworkSummary } from "@tz-ps-composer/sdk/generated/model/networkSummary";
import { useMemo } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
} from "@/components/data-grid";
import { LastSolve } from "@/features/networks/last-solve";
import { NetworkMenu } from "@/features/networks/network-menu";
import { useRenaming } from "@/features/networks/use-renaming";
import { UNASSIGNED } from "@/features/projects/constants";
import { ProjectName } from "@/features/projects/project-name";
import { useRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

type Cell<TValue = unknown> = DataGridCellProps<NetworkSummary, TValue>;

const PLAIN = { sortable: false, resizable: false, suppressMovable: true };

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
	return (
		<span
			className={cn(
				value === UNASSIGNED
					? "text-foreground-faint"
					: "text-foreground-secondary",
			)}
		>
			<ProjectName name={value} />
		</span>
	);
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

export function NetworksTable({ networks }: { networks: NetworkSummary[] }) {
	const { t, i18n } = useLingui();
	const navigate = useNavigate();
	const renaming = useRenaming();
	const columns = useMemo<DataGridColumn<NetworkSummary>[]>(() => {
		const count = (type: string, headerName: string) => ({
			...PLAIN,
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
				field: "name",
				headerName: t`Name`,
				flex: 2,
				cellRenderer: NameCell,
			},
			{
				...PLAIN,
				field: "project",
				headerName: t`Project`,
				flex: 1,
				cellRenderer: ProjectCell,
			},
			count("buses", t`Buses`),
			count("lines", t`Lines`),
			count("generators", t`Generators`),
			{
				...PLAIN,
				field: "snapshot_count",
				headerName: t`Snapshots`,
				numeric: true,
				width: 110,
				valueFormatter: ({ value }) => i18n.number(value),
			},
			{
				...PLAIN,
				colId: "last-solve",
				headerName: t`Last solve`,
				width: 140,
				valueGetter: ({ data }) => data,
				cellRenderer: LastSolveCell,
			},
			{
				...PLAIN,
				field: "updated_at",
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
	}, [t, i18n]);

	return (
		<div inert={renaming}>
			<DataGrid
				aria-label={t`Networks`}
				columns={columns}
				rows={networks}
				rowId={networkId}
				fitRows
				onRowOpen={(network) =>
					void navigate({
						to: "/projects/$project/networks/$name",
						params: { project: network.project, name: network.name },
					})
				}
			/>
		</div>
	);
}
