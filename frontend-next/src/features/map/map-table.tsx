import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import {
	createContext,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useMemo,
} from "react";
import type {
	DataGridCellProps,
	DataGridColumn,
	DataGridHandle,
} from "@/components/data-grid";
import { TooltipButton } from "@/components/tooltip-button";
import { ColumnChooser } from "@/features/components/column-chooser";
import { ComponentGrid } from "@/features/components/component-grid";
import {
	componentSeriesQueryOptions,
	componentTypeQueryOptions,
} from "@/features/components/components-page";
import {
	type OutputColumns,
	useColumnChoice,
} from "@/features/components/use-column-choice";
import {
	defaultColumns,
	gridFields,
	inDeclaredOrder,
	type TypeSeries,
} from "@/features/components/utils";
import { useInspector } from "@/features/inspector/use-inspector";
import {
	MAP_TYPE_GLYPH,
	MAP_TYPES,
	type MapType,
} from "@/features/map/constants";
import type { Selection } from "@/features/map/selection";
import { tableAt } from "@/features/map/selection";
import { useMapTable } from "@/features/map/use-map-table";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { ReadFailed } from "@/features/networks/read-failed";
import { typeLabel } from "@/features/networks/utils";
import { placeLink } from "@/features/shell/place-link";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { Button, buttonVariants } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	EllipsisIcon,
	ExternalLinkIcon,
	PanelBottomCloseIcon,
	PanelBottomOpenIcon,
	PanelRightCloseIcon,
	PanelRightIcon,
} from "@/ui/icons";
import { Skeleton } from "@/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

type MapTableRow = {
	type: MapType;
	inspected: string | null;
	container: RefObject<HTMLElement | null>;
	onFly: (selection: Selection) => void;
	onInspect: (selection: Selection) => void;
};

const RowActions = createContext<MapTableRow | null>(null);

const NO_SERIES: TypeSeries = {};
// The table shows inputs only.
const NO_OUTPUTS: OutputColumns = {
	names: new Set(),
	known: false,
	inView: false,
	defaultsFor: () => [],
};
const NO_ROWS: ComponentBody[] = [];

const ROW_CLASSES = { "group/row": () => true };

const clearReveal = () => useMapTable.setState({ reveal: null });

function MapTableName({ data }: DataGridCellProps<ComponentBody>) {
	const actions = useContext(RowActions);
	if (data === undefined || actions === null) return null;
	return (
		<Button
			variant="link"
			size="xs"
			className="max-w-full px-0 text-foreground"
			onClick={() => actions.onFly({ type: actions.type, name: data.name })}
		>
			<span className="truncate">{data.name}</span>
		</Button>
	);
}

function MapTableActions({ data }: DataGridCellProps<ComponentBody>) {
	const { t } = useLingui();
	const actions = useContext(RowActions);
	if (data === undefined || actions === null) return null;
	const selection = { type: actions.type, name: data.name };
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<TooltipButton
						variant="ghost"
						size="icon-xs"
						label={t`Row actions`}
						aria-label={t`${data.name} row actions`}
						side="left"
						container={actions.container}
						className="text-muted-foreground opacity-40 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
					/>
				}
			>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="w-50"
				container={actions.container}
			>
				{actions.inspected === data.name ? (
					<DropdownMenuItem
						onClick={() => useInspector.getState().target?.onClose()}
					>
						<PanelRightCloseIcon />
						{t`Close inspector`}
					</DropdownMenuItem>
				) : (
					<DropdownMenuItem onClick={() => actions.onInspect(selection)}>
						<PanelRightIcon />
						{t`Open in inspector`}
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

const IDENTITY: DataGridColumn<ComponentBody>[] = [
	{
		colId: "name",
		headerName: "name",
		pinned: "left",
		initialWidth: 200,
		minWidth: 160,
		suppressMovable: true,
		valueGetter: ({ data }) => data?.name,
		cellRenderer: MapTableName,
	},
	{
		colId: "actions",
		headerName: "",
		pinned: "left",
		width: 44,
		minWidth: 44,
		sortable: false,
		resizable: false,
		suppressMovable: true,
		cellClass: "flex items-center justify-center px-0!",
		cellRenderer: MapTableActions,
	},
];

export function MapTable({
	count,
	project,
	name,
	version,
	pinned,
	open,
	type,
	picked,
	rowsAt,
	filter,
	chip,
	container,
	onType,
	onOpen,
	onClose,
	onFly,
	onInspect,
}: {
	count: (type: MapType) => number;
	project: string;
	name: string;
	version: string;
	pinned?: string;
	open: boolean;
	type: MapType;
	picked: string | null;
	rowsAt: ReadonlySet<string> | null;
	filter: string | null;
	chip: ReactNode;
	container: RefObject<HTMLElement | null>;
	onType: (type: MapType) => void;
	onOpen: () => void;
	onClose: () => void;
	onFly: (selection: Selection) => void;
	onInspect: (selection: Selection) => void;
}) {
	const { t, i18n } = useLingui();
	const at = tableAt({ project, name, version: pinned });
	const reveal = useMapTable((state) =>
		state.reveal?.at === at && state.reveal.type === type
			? state.reveal.name
			: null,
	);
	const registerGrid = useCallback(
		(grid: DataGridHandle | null) => {
			useMapTable.setState({ grid, shows: at });
			return () =>
				useMapTable.setState((state) =>
					state.grid === grid ? { grid: null, shows: null } : {},
				);
		},
		[at],
	);
	const rows = useQuery({
		...getListComponentsQueryOptions(project, name, type, { version }),
		enabled: open,
	});
	const description = useQuery({
		...componentTypeQueryOptions("pypsa", type),
		enabled: open,
	});
	const seriesIndex = useQuery({
		...componentSeriesQueryOptions(project, name, rows.data?.version_id ?? ""),
		enabled: open && rows.data !== undefined,
	});
	const inspecting = useInspector(
		(state) => state.target?.project === project && state.target.name === name,
	);
	const inspected = inspecting ? picked : null;
	const none: Record<MapType, string> = {
		buses: t`No buses yet.`,
		lines: t`No lines yet.`,
		links: t`No links yet.`,
		transformers: t`No transformers yet.`,
		generators: t`No generators yet.`,
		loads: t`No loads yet.`,
		storage_units: t`No storage units yet.`,
		stores: t`No stores yet.`,
	};
	const noneAt: Partial<Record<MapType, string>> = {
		lines: t`No lines at ${filter} bus.`,
		links: t`No links at ${filter} bus.`,
		transformers: t`No transformers at ${filter} bus.`,
		generators: t`No generators at ${filter} bus.`,
		loads: t`No loads at ${filter} bus.`,
		storage_units: t`No storage units at ${filter} bus.`,
		stores: t`No stores at ${filter} bus.`,
	};
	const items = rows.data?.items;
	const held = seriesIndex.data?.series;
	const series =
		held !== undefined && Object.hasOwn(held, type)
			? (held[type] ?? NO_SERIES)
			: NO_SERIES;
	const fields = useMemo(
		() =>
			description.data === undefined
				? []
				: gridFields(description.data, items ?? NO_ROWS, series),
		[description.data, items, series],
	);
	const chosen = useMemo(
		() =>
			description.data === undefined
				? []
				: inDeclaredOrder(description.data, fields),
		[description.data, fields],
	);
	const defaults = useMemo(
		() => defaultColumns(fields, items ?? NO_ROWS, series),
		[fields, items, series],
	);
	const required = useMemo(
		() =>
			new Set(
				fields
					.filter((each) => each.required === true)
					.map((each) => each.name),
			),
		[fields],
	);
	const [visible, choose] = useColumnChoice(
		"pypsa",
		type,
		defaults,
		required,
		NO_OUTPUTS,
	);
	const actions = { type, inspected, container, onFly, onInspect };
	const listed = useMemo(
		() =>
			rowsAt === null
				? (items ?? [])
				: (items ?? []).filter((item) => rowsAt.has(item.name)),
		[items, rowsAt],
	);
	if (
		isApiNotFound(rows.error) &&
		!(
			pinned === undefined &&
			problemOf(rows.error)?.type === "/problems/version-not-found"
		)
	)
		throw notFound();
	const error = rows.error ?? description.error ?? seriesIndex.error;
	const loading =
		rows.data === undefined ||
		description.data === undefined ||
		seriesIndex.data === undefined;

	return (
		<section
			aria-label={t`Component table`}
			className={cn(
				"flex flex-col border-t bg-card",
				open ? "min-h-0 flex-1" : "shrink-0",
			)}
		>
			<div className="flex h-11 shrink-0 items-center gap-1 px-2">
				<ToggleGroup
					aria-label={t`Component types`}
					className="scroll-fade-x min-w-0 overflow-x-auto bg-transparent p-0"
					value={open ? [type] : []}
					onValueChange={([next]) => {
						if (next !== undefined) onType(next as MapType);
					}}
				>
					{MAP_TYPES.map((each) => (
						<ToggleGroupItem
							key={each}
							value={each}
							className="gap-1.5 px-2.5 font-normal data-pressed:bg-accent data-pressed:font-medium data-pressed:shadow-none hover:bg-accent"
						>
							<ComponentGlyph glyph={MAP_TYPE_GLYPH[each]} className="size-3" />
							{typeLabel(each)}
							<span className="text-xs text-foreground-faint tabular-nums">
								{i18n.number(count(each))}
							</span>
						</ToggleGroupItem>
					))}
				</ToggleGroup>
				<div className="min-w-2 flex-1" />
				{open && (
					<ColumnChooser
						fields={chosen}
						visible={visible}
						disabled={loading || Boolean(error)}
						container={container}
						onChange={choose}
						onResetWidths={() =>
							useMapTable.getState().grid?.resetColumnWidths()
						}
					/>
				)}
				{chip && <div className="flex min-w-24 max-w-64 shrink-4">{chip}</div>}
				<div className="flex shrink-0 items-center gap-1">
					{open ? (
						<>
							<Tooltip>
								<TooltipTrigger
									render={
										<Link
											{...placeLink(project, name, pinned ?? null, {
												tab: "components",
												type,
											})}
											aria-label={t`Open in Components`}
											className={buttonVariants({
												variant: "ghost",
												size: "icon",
											})}
										/>
									}
								>
									<ExternalLinkIcon />
								</TooltipTrigger>
								<TooltipContent side="top" container={container}>
									{t`Open in Components`}
								</TooltipContent>
							</Tooltip>
							<TooltipButton
								variant="ghost"
								size="icon"
								label={t`Close table`}
								side="top"
								container={container}
								onClick={onClose}
							>
								<PanelBottomCloseIcon />
							</TooltipButton>
						</>
					) : (
						<TooltipButton
							variant="ghost"
							size="icon"
							label={t`Show table`}
							side="top"
							container={container}
							onClick={onOpen}
						>
							<PanelBottomOpenIcon />
						</TooltipButton>
					)}
				</div>
			</div>
			{open && (
				<div className="flex min-h-0 flex-1 flex-col border-t">
					{error ? (
						<ReadFailed
							error={error}
							className="p-4"
							onRetry={() => {
								if (rows.error) void rows.refetch();
								if (description.error) void description.refetch();
								if (seriesIndex.error) void seriesIndex.refetch();
							}}
						/>
					) : (
						<RowActions value={actions}>
							{loading ? (
								<div className="flex flex-col gap-3 p-4">
									<Skeleton className="h-7.5" />
									<Skeleton className="h-7.5" />
									<Skeleton className="h-7.5" />
								</div>
							) : (
								<ComponentGrid
									ref={registerGrid}
									label={typeLabel(type)}
									fields={fields}
									visible={visible}
									rows={listed}
									series={series}
									identity={IDENTITY}
									selectOnArrival={picked}
									scrollTo={reveal}
									onScrolledTo={clearReveal}
									compact
									rowClasses={ROW_CLASSES}
									noRows={
										<p className="text-sm text-muted-foreground">
											{(rowsAt !== null && noneAt[type]) || none[type]}
										</p>
									}
								/>
							)}
						</RowActions>
					)}
				</div>
			)}
		</section>
	);
}
