import { plural } from "@lingui/core/macro";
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
import { TypeSwitcher } from "@/features/components/type-switcher";
import { useTypeList } from "@/features/components/use-type-list";
import { CUSTOM_CONSTRAINTS } from "@/features/constraints/constants";
import { ConstraintPanel } from "@/features/constraints/constraint-panel";
import { ExpressionText } from "@/features/expressions/expression-text";
import { ReadFailed } from "@/features/networks/read-failed";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import {
	Download,
	PanelLeftCloseIcon,
	PanelLeftIcon,
	SearchIcon,
} from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";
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
				render={
					<span
						data-expression={data.expression}
						className="block min-w-0 truncate font-mono"
					/>
				}
			>
				<ExpressionText text={data.expression} />
			</TooltipTrigger>
			<TooltipContent className="max-w-xl font-mono break-all">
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
	const listHidden = useTypeList((state) => state.hidden);
	const toggleList = useTypeList((state) => state.toggleHidden);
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
	const total = constraints.length;
	const shownRows = view?.count ?? total;
	const narrowed = view?.filtered ?? false;
	const exportCsv = () => {
		if (grid.current === null) return;
		grid.current.exportCsv({
			fileName: narrowed
				? `${CUSTOM_CONSTRAINTS}-filtered`
				: CUSTOM_CONSTRAINTS,
			allColumns: true,
		});
		const of = i18n.number(total);
		const count = i18n.number(shownRows);
		toast.add({
			title: plural(shownRows, {
				one: "Exported # row as CSV",
				other: "Exported # rows as CSV",
			}),
			description: narrowed
				? t`Filtered view: ${count} of ${of} ${lower}`
				: undefined,
			type: "success",
		});
	};
	const close = () => {
		setOpened(undefined);
		grid.current?.focus();
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
			<Card
				aria-labelledby={title}
				aria-busy={network.data === undefined && !network.isError}
				className="min-h-0 min-w-0 flex-1"
			>
				<div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
						<div className="flex items-center gap-3 self-stretch">
							<Button
								variant="ghost"
								size="icon"
								aria-label={
									listHidden ? t`Show components list` : t`Hide components list`
								}
								title={
									listHidden ? t`Show components list` : t`Hide components list`
								}
								onClick={toggleList}
								className="text-muted-foreground"
							>
								{listHidden ? <PanelLeftIcon /> : <PanelLeftCloseIcon />}
							</Button>
							<span
								aria-hidden
								className="mx-0.5 w-px self-stretch bg-border"
							/>
						</div>
						<h1 id={title} className="flex min-w-0 items-center">
							<TypeSwitcher
								project={project}
								name={name}
								version={version ?? null}
								type={CUSTOM_CONSTRAINTS}
								declared={types.data?.items ?? []}
								counts={network.data?.component_counts ?? {}}
							/>
						</h1>
						<InputGroup
							variant="filled"
							className="h-8 w-55 min-w-40 shrink rounded-md"
						>
							<InputGroupAddon className="ps-3 text-foreground-secondary">
								<SearchIcon />
							</InputGroupAddon>
							<InputGroupInput
								type="search"
								value={quickFilter}
								onChange={(event) => setQuickFilter(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Escape") setQuickFilter("");
								}}
								placeholder={t`Filter rows`}
								aria-label={t`Filter rows`}
							/>
						</InputGroup>
					</div>
					<Button
						variant="ghost"
						disabled={network.data === undefined}
						onClick={exportCsv}
					>
						<Download />
						{t`Export`}
					</Button>
				</div>
				{network.data === undefined && network.isError ? (
					<ReadFailed
						title={t`Custom constraints could not be read`}
						error={network.error}
						onRetry={() => void network.refetch()}
						className="items-center p-10 text-center"
					/>
				) : network.data === undefined ? (
					<div className="flex flex-col">
						{["a", "b", "c"].map((row) => (
							<div
								key={row}
								className="flex h-9 items-center gap-6 border-b px-4"
							>
								<Skeleton className="h-3 flex-1 bg-foreground/8" />
							</div>
						))}
					</div>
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
						noRows={
							<p className="px-6 py-14 text-center font-medium text-foreground">
								{t`No custom constraints`}
							</p>
						}
					/>
				)}
			</Card>
			{shown !== undefined && network.data !== undefined && (
				<Card
					aria-labelledby={panelHeading}
					className="max-h-1/2 min-h-0 w-full shrink-0 md:max-h-none md:w-90"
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
