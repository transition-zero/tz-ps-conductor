import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model";
import { getGetFrameworkComponentTypeQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	createContext,
	type ReactNode,
	type RefObject,
	useContext,
	useMemo,
} from "react";
import {
	DataGrid,
	type DataGridCellProps,
	type DataGridColumn,
	type DataGridHandle,
} from "@/components/data-grid";
import { useInspector } from "@/features/inspector/use-inspector";
import { useShownValue } from "@/features/inspector/use-shown-value";
import {
	MAP_TYPE_GLYPH,
	MAP_TYPES,
	type MapType,
	PICKED_ROW,
} from "@/features/map/constants";
import type { Selection } from "@/features/map/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { ReadFailed } from "@/features/networks/read-failed";
import { placeLink } from "@/features/shell/place-link";
import { isApiNotFound } from "@/lib/errors";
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

type MapTableRow = {
	type: MapType;
	inspected: string | null;
	container: RefObject<HTMLElement | null>;
	onFly: (selection: Selection) => void;
	onInspect: (selection: Selection) => void;
};

const RowActions = createContext<MapTableRow | null>(null);

const rowName = (row: ComponentBody) => row.name;

function MapTableName({ data }: DataGridCellProps<ComponentBody>) {
	const { t } = useLingui();
	const actions = useContext(RowActions);
	if (data === undefined || actions === null) return null;
	const selection = { type: actions.type, name: data.name };
	return (
		<span className="flex h-full items-center justify-between gap-1">
			<button
				type="button"
				className="truncate font-medium hover:underline"
				onClick={() => actions.onFly(selection)}
			>
				{data.name}
			</button>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t`${data.name} row actions`}
							className="text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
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
		</span>
	);
}

export function MapTable({
	count,
	project,
	name,
	version,
	pinned,
	open,
	type,
	picked,
	shown: only,
	chip,
	grid,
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
	shown: ReadonlySet<string> | null;
	chip: ReactNode;
	grid: RefObject<DataGridHandle | null>;
	container: RefObject<HTMLElement | null>;
	onType: (type: MapType) => void;
	onOpen: () => void;
	onClose: () => void;
	onFly: (selection: Selection) => void;
	onInspect: (selection: Selection) => void;
}) {
	const { t, i18n } = useLingui();
	const shown = useShownValue();
	const rows = useQuery({
		...getListComponentsQueryOptions(project, name, type, { version }),
		enabled: open,
	});
	const description = useQuery({
		...getGetFrameworkComponentTypeQueryOptions("pypsa", type),
		enabled: open,
	});
	const inspected = useInspector((state) =>
		state.target?.project === project &&
		state.target.name === name &&
		state.target.type === type
			? state.target.component
			: null,
	);
	const label: Record<MapType, string> = {
		buses: t`Buses`,
		lines: t`Lines`,
		links: t`Links`,
		transformers: t`Transformers`,
		generators: t`Generators`,
		loads: t`Loads`,
		storage_units: t`Storage units`,
		stores: t`Stores`,
	};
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
	const noneAt: Record<MapType, string> = {
		buses: t`No buses at the filtered buses.`,
		lines: t`No lines at the filtered buses.`,
		links: t`No links at the filtered buses.`,
		transformers: t`No transformers at the filtered buses.`,
		generators: t`No generators at the filtered buses.`,
		loads: t`No loads at the filtered buses.`,
		storage_units: t`No storage units at the filtered buses.`,
		stores: t`No stores at the filtered buses.`,
	};
	const yes = t`True`;
	const no = t`False`;
	const fields = description.data?.fields;
	const columns = useMemo<DataGridColumn<ComponentBody>[]>(
		() => [
			{
				colId: "name",
				headerName: "name",
				pinned: "left",
				width: 200,
				suppressMovable: true,
				valueGetter: ({ data }) => data?.name,
				cellRenderer: MapTableName,
			},
			...(fields ?? [])
				.filter((field) => !field.is_output)
				.map((field): DataGridColumn<ComponentBody> => {
					const numeric =
						field.value_type === "float" || field.value_type === "int";
					const unset = (row: ComponentBody | undefined) =>
						row?.[field.name] === undefined || row[field.name] === null;
					return {
						colId: field.name,
						headerName: field.unit ? `${field.name} ${field.unit}` : field.name,
						numeric,
						valueGetter: ({ data }) =>
							unset(data) ? field.default : data?.[field.name],
						valueFormatter: ({ value }) =>
							typeof value === "boolean"
								? value
									? yes
									: no
								: typeof value === "number"
									? i18n.number(value, { maximumFractionDigits: 3 })
									: shown(value, numeric) || "—",
						cellClass: (row) =>
							unset(row) ? "italic text-foreground-faint" : undefined,
					};
				}),
		],
		[fields, shown, yes, no, i18n],
	);
	const rowClasses = useMemo(
		() => ({
			"group/row": () => true,
			[PICKED_ROW]: (row: ComponentBody) => row.name === picked,
		}),
		[picked],
	);
	const actions = useMemo(
		() => ({ type, inspected, container, onFly, onInspect }),
		[type, inspected, container, onFly, onInspect],
	);
	const items = rows.data?.items;
	const listed = useMemo(
		() =>
			only === null
				? (items ?? [])
				: (items ?? []).filter((item) => only.has(item.name)),
		[items, only],
	);
	if (isApiNotFound(rows.error)) throw notFound();
	const error = rows.error ?? description.error;
	const loading = rows.data === undefined || description.data === undefined;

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
							{label[each]}
							<span className="text-xs text-foreground-faint tabular-nums">
								{i18n.number(count(each))}
							</span>
						</ToggleGroupItem>
					))}
				</ToggleGroup>
				<div className="ms-auto flex shrink-0 items-center gap-1 ps-2">
					{open && chip}
					{open ? (
						<>
							<Link
								{...placeLink(project, name, pinned ?? null, {
									tab: "components",
									type,
								})}
								aria-label={t`Open in Components`}
								title={t`Open in Components`}
								className={buttonVariants({ variant: "ghost", size: "icon" })}
							>
								<ExternalLinkIcon />
							</Link>
							<Button
								variant="ghost"
								size="icon"
								aria-label={t`Close table`}
								title={t`Close table`}
								onClick={onClose}
							>
								<PanelBottomCloseIcon />
							</Button>
						</>
					) : (
						<Button
							variant="ghost"
							size="icon"
							aria-label={t`Show table`}
							title={t`Show table`}
							onClick={onOpen}
						>
							<PanelBottomOpenIcon />
						</Button>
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
							}}
						/>
					) : (
						<RowActions value={actions}>
							<DataGrid
								ref={grid}
								aria-label={label[type]}
								className="rounded-none border-0"
								compact
								columns={columns}
								rows={listed}
								rowId={rowName}
								rowClasses={rowClasses}
								empty={
									loading ? (
										<div className="flex flex-col gap-3 p-4">
											<Skeleton className="h-7.5" />
											<Skeleton className="h-7.5" />
											<Skeleton className="h-7.5" />
										</div>
									) : (
										<p className="px-4 py-6 text-center text-sm text-muted-foreground">
											{only === null ? none[type] : noneAt[type]}
										</p>
									)
								}
							/>
						</RowActions>
					)}
				</div>
			)}
		</section>
	);
}
