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
	useState,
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
} from "@/features/map/constants";
import { MapColumns } from "@/features/map/map-columns";
import { useMapTable } from "@/features/map/use-map-table";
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
	onFly: (selection: Selection, row: ComponentBody) => void;
	onInspect: (selection: Selection) => void;
};

const RowActions = createContext<MapTableRow | null>(null);

const rowName = (row: ComponentBody) => row.name;

const NONE: ReadonlySet<string> = new Set();

const ROW_CLASSES = { "group/row": () => true };

const registerGrid = (grid: DataGridHandle | null) =>
	useMapTable.setState({ grid });

const clearReveal = () => useMapTable.setState({ reveal: null });

function MapTableName({ data }: DataGridCellProps<ComponentBody>) {
	const actions = useContext(RowActions);
	if (data === undefined || actions === null) return null;
	return (
		<button
			type="button"
			className="truncate font-medium hover:underline"
			onClick={() =>
				actions.onFly({ type: actions.type, name: data.name }, data)
			}
		>
			{data.name}
		</button>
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
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t`${data.name} row actions`}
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
	onFly: (selection: Selection, row: ComponentBody) => void;
	onInspect: (selection: Selection) => void;
}) {
	const { t, i18n } = useLingui();
	const shown = useShownValue();
	const reveal = useMapTable((state) => state.reveal);
	const [hiddenBy, setHiddenBy] = useState<
		Partial<Record<MapType, ReadonlySet<string>>>
	>({});
	const hidden = hiddenBy[type] ?? NONE;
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
	const noneAt: Partial<Record<MapType, string>> = {
		lines: t`No lines at ${filter} bus.`,
		links: t`No links at ${filter} bus.`,
		transformers: t`No transformers at ${filter} bus.`,
		generators: t`No generators at ${filter} bus.`,
		loads: t`No loads at ${filter} bus.`,
		storage_units: t`No storage units at ${filter} bus.`,
		stores: t`No stores at ${filter} bus.`,
	};
	const yes = t`True`;
	const no = t`False`;
	const items = rows.data?.items;
	const families = description.data?.port_families;
	const members = useMemo(() => {
		const patterns = (families ?? [])
			.filter((family) => family.input)
			.map((family) => ({
				base: family.base,
				match: new RegExp(family.pattern),
			}));
		const found = new Map<string, string>();
		for (const item of items ?? [])
			for (const key of Object.keys(item))
				for (const { base, match } of patterns)
					if (match.test(key)) found.set(key, base);
		return [...found].sort(([a], [b]) =>
			a.localeCompare(b, undefined, { numeric: true }),
		);
	}, [items, families]);
	const fields = useMemo(
		() =>
			(description.data?.fields ?? [])
				.filter((field) => !field.is_output)
				.flatMap((field) => [
					field,
					...members
						.filter(([, base]) => base === field.name)
						.map(([member]) => ({
							...field,
							name: member,
							display_name: member,
						})),
				]),
		[description.data, members],
	);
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
			...fields.map((field): DataGridColumn<ComponentBody> => {
				const numeric =
					field.value_type === "float" || field.value_type === "int";
				const unset = (row: ComponentBody | undefined) =>
					row?.[field.name] === undefined || row[field.name] === null;
				return {
					colId: field.name,
					headerName: field.unit ? `${field.name} ${field.unit}` : field.name,
					hide: hidden.has(field.name),
					numeric,
					valueGetter: ({ data }) =>
						unset(data) ? field.default : data?.[field.name],
					valueFormatter: ({ value }) =>
						typeof value === "boolean"
							? value
								? yes
								: no
							: shown(value, numeric) || "—",
					cellClass: (row) =>
						unset(row) ? "italic text-foreground-faint" : undefined,
				};
			}),
		],
		[fields, hidden, shown, yes, no],
	);
	const actions = useMemo(
		() => ({ type, inspected, container, onFly, onInspect }),
		[type, inspected, container, onFly, onInspect],
	);
	const listed = useMemo(
		() =>
			rowsAt === null
				? (items ?? [])
				: (items ?? []).filter((item) => rowsAt.has(item.name)),
		[items, rowsAt],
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
				{open && chip && (
					<div className="ms-auto flex min-w-24 max-w-66 shrink-4 ps-2">
						{chip}
					</div>
				)}
				<div
					className={cn(
						"flex shrink-0 items-center gap-1",
						open && chip ? "ps-1" : "ms-auto ps-2",
					)}
				>
					{open ? (
						<>
							{fields.length > 0 && (
								<MapColumns
									fields={fields}
									hidden={hidden}
									container={container}
									onHiddenChange={(next) =>
										setHiddenBy((was) => ({ ...was, [type]: next }))
									}
								/>
							)}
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
								ref={registerGrid}
								selectedRowId={picked}
								scrollTo={reveal?.type === type ? reveal.name : null}
								onScrolledTo={clearReveal}
								aria-label={label[type]}
								className="rounded-none border-0"
								compact
								columns={columns}
								rows={loading ? [] : listed}
								rowId={rowName}
								rowClasses={ROW_CLASSES}
								empty={
									loading ? (
										<div className="flex flex-col gap-3 p-4">
											<Skeleton className="h-7.5" />
											<Skeleton className="h-7.5" />
											<Skeleton className="h-7.5" />
										</div>
									) : (
										<p className="px-4 py-6 text-center text-sm text-muted-foreground">
											{(rowsAt !== null && noneAt[type]) || none[type]}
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
