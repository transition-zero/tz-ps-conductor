import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type { Constraint } from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useCallback, useId, useMemo, useRef, useState } from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
} from "@/components/data-grid";
import {
	TypeCard,
	TypeCardHeader,
	TypeCardSkeleton,
} from "@/features/components/type-card";
import { exportShown } from "@/features/components/utils";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import { ConstraintPanel } from "@/features/constraints/constraint-panel";
import { ExpressionText } from "@/features/expressions/expression-text";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { Download } from "@/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const NONE: Constraint[] = [];
const rowId = (constraint: Constraint) => constraint.name;

function Key({ name }: { name: string }) {
	return (
		<span className="font-mono text-xs font-normal text-foreground-faint">
			{name}
		</span>
	);
}

function ExpressionCell({ data }: DataGridCellProps<Constraint>) {
	if (data === undefined) return null;
	return (
		<Tooltip>
			<TooltipTrigger
				render={<span className="block min-w-0 truncate font-mono" />}
			>
				<ExpressionText text={data.expression} />
			</TooltipTrigger>
			<TooltipContent className="max-w-xl font-mono break-all whitespace-pre-wrap">
				{data.expression}
			</TooltipContent>
		</Tooltip>
	);
}

function DescriptionCell({ data }: DataGridCellProps<Constraint>) {
	if (data?.description === undefined) return null;
	return (
		<span className="block truncate text-foreground-secondary">
			{data.description}
		</span>
	);
}

export interface CustomConstraintsProps {
	project: string;
	name: string;
	version?: string;
}

export function CustomConstraints({
	project,
	name,
	version,
}: CustomConstraintsProps) {
	const { t, i18n } = useLingui();
	const title = useId();
	const panelHeading = useId();
	const grid = useRef<DataGridHandle>(null);
	const [quickFilter, setQuickFilter] = useState("");
	const [view, setView] = useState<{ count: number; filtered: boolean }>();
	const onShownChange = useCallback(
		(count: number, filtered: boolean) =>
			setView((was) =>
				was?.count === count && was.filtered === filtered
					? was
					: { count, filtered },
			),
		[],
	);
	const [opened, setOpened] = useState<string>();
	const [focusCell, setFocusCell] = useState<{
		rowId: string;
		colId: string;
	}>();
	const onFocusCellUsed = useCallback(() => setFocusCell(undefined), []);
	const network = useQuery(networkOverviewQueryOptions(project, name, version));
	const framework = network.data?.framework ?? "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const constraints = network.data?.constraints ?? NONE;
	const shown = constraints.find((each) => each.name === opened);
	const lower = t({
		message: "custom constraints",
		context: "inside a sentence",
	});
	const columns = useMemo(
		(): DataGridColumn<Constraint>[] => [
			{
				colId: "name",
				headerName: t`Name`,
				headerEnd: <Key name="name" />,
				exportHeader: "name",
				valueGetter: ({ data }) => data?.name,
				filter: "text",
				pinned: "left",
				initialWidth: 200,
				minWidth: 160,
				cellClass: "font-medium",
			},
			{
				colId: "expression",
				headerName: t`Expression`,
				headerEnd: <Key name="expression" />,
				exportHeader: "expression",
				valueGetter: ({ data }) => data?.expression,
				cellRenderer: ExpressionCell,
				filter: "text",
				flex: 2,
				minWidth: 240,
				onOpen: (row) => setOpened(row.name),
			},
			{
				colId: "description",
				headerName: t`Description`,
				headerEnd: <Key name="description" />,
				exportHeader: "description",
				valueGetter: ({ data }) => data?.description ?? "",
				cellRenderer: DescriptionCell,
				filter: "text",
				flex: 1,
				minWidth: 200,
			},
		],
		[t],
	);
	const exportCsv = () =>
		exportShown(grid.current, {
			type: CUSTOM_CONSTRAINTS,
			allColumns: true,
			shown: view?.count ?? constraints.length,
			total: constraints.length,
			narrowed: view?.filtered ?? false,
			lower,
			i18n,
		});
	const close = () => {
		// A focus request for a row a filter hides would wait, and take focus when it shows.
		if (opened !== undefined && grid.current?.isShown(opened))
			setFocusCell({ rowId: opened, colId: "expression" });
		else grid.current?.focus();
		setOpened(undefined);
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
			<TypeCard
				aria-labelledby={title}
				aria-busy={network.data === undefined && !network.isError}
			>
				<TypeCardHeader
					titleId={title}
					project={project}
					name={name}
					version={version}
					type={CUSTOM_CONSTRAINTS}
					declared={types.data?.items ?? []}
					counts={network.data?.component_counts ?? {}}
					quickFilter={quickFilter}
					onQuickFilterChange={setQuickFilter}
				>
					<Button
						variant="ghost"
						disabled={network.data === undefined}
						onClick={exportCsv}
					>
						<Download />
						{t`Export`}
					</Button>
				</TypeCardHeader>
				{network.data === undefined && network.isError ? (
					<ReadFailed
						title={t`Custom constraints could not be read`}
						error={network.error}
						onRetry={() => void network.refetch()}
						className="items-center p-10 text-center"
					/>
				) : network.data === undefined ? (
					<TypeCardSkeleton />
				) : (
					<DataGrid<Constraint>
						ref={grid}
						aria-label={t`Custom constraints`}
						look="sheet"
						framed={false}
						columns={columns}
						rows={constraints}
						rowId={rowId}
						quickFilter={quickFilter}
						onShownChange={onShownChange}
						focusCell={focusCell}
						onFocusCellUsed={onFocusCellUsed}
						noRows={
							<p className="px-6 py-14 text-center font-medium text-foreground">
								{t`No custom constraints`}
							</p>
						}
					/>
				)}
			</TypeCard>
			{shown !== undefined && network.data !== undefined && (
				<Card
					aria-labelledby={panelHeading}
					className="max-h-1/2 min-h-0 w-full shrink-0 md:max-h-none md:w-90"
					onKeyDown={(event) => {
						if (event.key !== "Escape" || event.defaultPrevented) return;
						event.preventDefault();
						close();
					}}
				>
					<ConstraintPanel
						key={shown.name}
						network={network.data}
						constraint={shown}
						headingId={panelHeading}
						onClose={close}
					/>
				</Card>
			)}
		</div>
	);
}
