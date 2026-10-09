import { PlusIcon, TrashIcon } from "@phosphor-icons/react";
import {
	type QueryClient,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { readProblem } from "#/features/projects/problem";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { DataGrid } from "#/lib/data-grid";
import {
	getGetNetworkSeriesIndexQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "#/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "#/sdk/generated/registry/registry";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	PageBody,
	PageHeader,
	PageHeaderActions,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { AddComponentSheet, type SheetSource } from "./add/add-component-sheet";
import { DeleteComponentsDialog } from "./delete/delete-dialog";
import {
	applyDeletePlan,
	type DeleteReading,
	type DraftReferences,
	planDeletes,
	readDraftReferences,
	readReferrers,
} from "./delete/plan";
import {
	type DraftRow,
	deletedBy,
	type EntryKey,
	editField,
	emptyDraft,
	renameComponent,
	restoreComponent,
	revertEntry,
	revertField,
} from "./draft/draft";
import { readDraft, updateDraft } from "./draft/store";
import { useComponentsEditor } from "./editor-context";
import { ColumnChooser, useColumnChoice } from "./grid/column-chooser";
import { componentColumns, referenceTargets } from "./grid/columns";
import {
	defaultColumns,
	gridFields,
	type TypeSeries,
} from "./grid/grid-fields";
import { incomingFields } from "./incoming";
import {
	componentRowsQueryOptions,
	useComponentRows,
} from "./rows/component-rows";
import { singular } from "./type-label";
import { useDraft } from "./use-draft";

// `add` opens the Add sheet once the page shows, as a link from elsewhere asks.
export interface ComponentTypeSearch {
	add?: true;
}

export function readComponentTypeSearch(
	search: Record<string, unknown>,
): ComponentTypeSearch {
	return search.add === true ? { add: true } : {};
}

export async function loadComponentTypeGridPage(
	queryClient: QueryClient,
	project: string,
	network: string,
	type: string,
): Promise<void> {
	try {
		const { framework } = await queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(project, network),
		);
		void queryClient.prefetchQuery(
			getGetNetworkSeriesIndexQueryOptions(project, network),
		);
		const types = await queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		);
		if (!types.items.some((item) => item.url_token === type)) {
			throw notFound();
		}
		await Promise.all([
			queryClient.ensureQueryData(
				getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
			),
			queryClient.ensureQueryData(
				componentRowsQueryOptions(project, network, type),
			),
		]);
	} catch (error) {
		throw notFoundFrom(error, { project, network });
	}
}

const NO_SERIES: TypeSeries = {};

const NONE: string[] = [];

const rowId = (row: DraftRow) => row.key;

function summaryOf(selected: number, seriesFailed: boolean) {
	const parts = [
		...(selected > 0 ? [`${selected} selected`] : []),
		...(seriesFailed ? ["Could not read the network's series."] : []),
	];
	return parts.length === 0 ? undefined : parts.join(" · ");
}

// AG Grid's theme styles rows outside Tailwind's layers, so a row's look is set on
// its cells, and with `!` where the theme sets the same property.
const ROW_CLASSES = {
	"[&_.ag-cell]:bg-success/10": (row: DraftRow) => row.status === "created",
	"[&_.ag-cell]:bg-destructive/10 [&_.ag-cell]:text-muted-foreground! [&_.ag-cell]:line-through":
		(row: DraftRow) => row.status === "deleted",
};

export function ComponentTypeGridPage({
	project,
	network,
	type,
	add = false,
}: {
	project: string;
	network: string;
	type: string;
	add?: boolean;
}) {
	const navigate = useNavigate();
	const {
		data: { framework, version_id: versionId },
	} = useSuspenseQuery(getGetNetworkSuspenseQueryOptions(project, network));
	const { data: description } = useSuspenseQuery(
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: types } = useSuspenseQuery(
		getListFrameworkComponentTypesSuspenseQueryOptions(framework),
	);
	const rows = useComponentRows(
		project,
		network,
		type,
		description.component_type,
	);
	// Saved bodies too, so a column the draft clears stays until the draft is saved.
	const bodies = useMemo(
		() =>
			rows.flatMap((row) =>
				row.saved === undefined || row.saved === row.body
					? [row.body]
					: [row.saved, row.body],
			),
		[rows],
	);
	const savedCount = rows.filter((row) => row.status !== "created").length;
	const seriesIndex = useQuery(
		getGetNetworkSeriesIndexQueryOptions(project, network),
	);
	const series = seriesIndex.data?.series[type] ?? NO_SERIES;

	const fields = useMemo(
		() => gridFields(description, bodies),
		[description, bodies],
	);
	const defaults = useMemo(
		() => defaultColumns(fields, bodies),
		[fields, bodies],
	);
	const [visible, choose] = useColumnChoice(framework, type, defaults);
	const tokens = useMemo(
		() =>
			new Map(types.items.map((item) => [item.component_type, item.url_token])),
		[types],
	);
	const [adding, setAdding] = useState(add);
	const [sourced, setSourced] = useState<Omit<SheetSource, "series">>();
	const queryClient = useQueryClient();
	const [selection, setSelection] = useState<{ type: string; ids: string[] }>({
		type,
		ids: [],
	});
	const selected = selection.type === type ? selection.ids : NONE;
	const select = useCallback(
		(ids: string[]) => setSelection({ type, ids }),
		[type],
	);
	// The plan follows the draft, which another tab can change while the dialog is open.
	const [pending, setPending] = useState<{
		readings: DeleteReading[];
		created: EntryKey[];
		references: DraftReferences;
	}>();
	const draft = useDraft(project, network);
	const plan = useMemo(
		() =>
			pending &&
			planDeletes(
				draft ?? emptyDraft(versionId ?? ""),
				pending.readings,
				pending.created,
				pending.references,
			),
		[draft, pending, versionId],
	);
	const [reading, setReading] = useState(false);
	const typeNames = useMemo(
		() =>
			new Map(types.items.map((item) => [item.url_token, item.component_type])),
		[types],
	);
	const { clearRefusal, focus } = useComponentsEditor();
	const focusCell = useMemo(
		() =>
			focus?.type === type
				? { rowId: focus.key, colId: focus.field }
				: undefined,
		[focus, type],
	);
	const incoming = useMemo(
		() => incomingFields(description, tokens),
		[description, tokens],
	);
	const startDelete = useCallback(
		async (chosen: readonly DraftRow[]) => {
			const base = versionId ?? "";
			const live = chosen.filter((row) => row.status !== "deleted");
			const keys = (rows: DraftRow[]): EntryKey[] =>
				rows.map((row) => ({ type, name: row.key }));
			const created = keys(live.filter((row) => row.status === "created"));
			const saved = keys(live.filter((row) => row.status !== "created"));
			if (live.length === 0) {
				return;
			}
			if (saved.length === 0) {
				updateDraft(project, network, base, (current) =>
					applyDeletePlan(current, planDeletes(current, [], created), incoming),
				);
				select([]);
				return;
			}
			setReading(true);
			try {
				const current = readDraft(project, network);
				const [readings, references] = await Promise.all([
					readReferrers(
						queryClient,
						{
							project,
							network,
							version: current?.baseVersion ?? versionId ?? undefined,
						},
						saved,
					),
					readDraftReferences(queryClient, framework, current, typeNames),
				]);
				setPending({ readings, created, references });
			} catch (error) {
				toast.error(
					readProblem(error)?.detail ??
						"Could not read what requires these components.",
				);
			} finally {
				setReading(false);
			}
		},
		[
			queryClient,
			project,
			network,
			framework,
			versionId,
			type,
			typeNames,
			incoming,
			select,
		],
	);
	const confirmDelete = () => {
		if (pending !== undefined) {
			updateDraft(project, network, versionId ?? "", (current) =>
				applyDeletePlan(
					current,
					planDeletes(
						current,
						pending.readings,
						pending.created,
						pending.references,
					),
					incoming,
				),
			);
		}
		setPending(undefined);
		select([]);
	};
	const selectedRows = useMemo(() => {
		const ids = new Set(selected);
		return rows.filter((row) => ids.has(row.key) && row.status !== "deleted");
	}, [rows, selected]);

	const columns = useMemo(() => {
		const base = versionId ?? "";
		const keyOf = (row: DraftRow) => ({ type, name: row.key });
		return componentColumns(fields, visible, {
			project,
			network,
			framework,
			type,
			componentType: description.component_type,
			tokens,
			series,
			edit: (row, field, value) => {
				clearRefusal(type, row.key, field);
				updateDraft(project, network, base, (draft) =>
					editField(draft, keyOf(row), field, value, row.saved),
				);
			},
			rename: (row, name) => {
				clearRefusal(type, row.key, "name");
				updateDraft(project, network, base, (draft) =>
					renameComponent(draft, keyOf(row), name, row.saved, incoming),
				);
			},
			revert: (row, field) => {
				clearRefusal(type, row.key, field);
				updateDraft(project, network, base, (draft) =>
					revertField(draft, keyOf(row), field, incoming),
				);
			},
			reset: (row) => {
				clearRefusal(type, row.key);
				updateDraft(project, network, base, (draft) =>
					revertEntry(draft, keyOf(row), incoming),
				);
			},
			duplicate: (row) => setSourced({ mode: "duplicate", row }),
			editRow: (row) => setSourced({ mode: "edit", row }),
			remove: (row) => void startDelete([row]),
			restore: (row) => {
				const current = readDraft(project, network);
				const restored =
					(current && deletedBy(current, keyOf(row))) ?? keyOf(row);
				clearRefusal(restored.type, restored.name);
				updateDraft(project, network, base, (draft) =>
					restoreComponent(draft, keyOf(row)),
				);
			},
		});
	}, [
		fields,
		visible,
		project,
		network,
		framework,
		type,
		description,
		tokens,
		series,
		versionId,
		incoming,
		clearRefusal,
		startDelete,
	]);

	return (
		<PageBody>
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle className="flex items-baseline gap-2">
						{description.component_type}
						<span className="font-normal text-base text-muted-foreground tabular-nums">
							{savedCount}
						</span>
					</PageHeaderTitle>
					<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
						<Link
							to="/projects/$project/networks/$name"
							params={{ project, name: network }}
							className="text-primary hover:underline dark:text-foreground"
						>
							{network}
						</Link>
						<Badge
							variant="outline"
							className="font-mono"
							render={
								<Link
									to="/frameworks/$framework/component-types/$type"
									params={{ framework, type }}
								/>
							}
						>
							{type}
						</Badge>
					</PageHeaderSubtitle>
				</PageHeaderHeading>
				<PageHeaderActions>
					<Button onClick={() => setAdding(true)}>
						<PlusIcon />
						Add {singular(description.component_type)}
					</Button>
				</PageHeaderActions>
			</PageHeader>
			<DataGrid
				columns={columns}
				rows={rows}
				rowId={rowId}
				rowClasses={ROW_CLASSES}
				focusCell={focusCell}
				filterPlaceholder="Filter rows…"
				exportFileName={`${network}-${type}.csv`}
				selection={{ selected, onChange: select }}
				summary={summaryOf(selected.length, seriesIndex.isError)}
				actions={
					<>
						<Button
							variant="outline"
							size="sm"
							disabled={selectedRows.length === 0 || reading}
							onClick={() => void startDelete(selectedRows)}
						>
							<TrashIcon data-icon="inline-start" />
							Delete
						</Button>
						<ColumnChooser
							fields={fields}
							visible={visible}
							onChange={choose}
						/>
					</>
				}
				empty={
					<p className="text-muted-foreground text-sm">
						No {type.replaceAll("_", " ")} yet.
					</p>
				}
			/>
			{plan !== undefined && (
				<DeleteComponentsDialog
					plan={plan}
					type={type}
					componentType={description.component_type}
					typeNames={typeNames}
					onConfirm={confirmDelete}
					onCancel={() => setPending(undefined)}
				/>
			)}
			<AddComponentSheet
				open={adding || sourced !== undefined}
				onOpenChange={(open) => {
					setAdding(open);
					if (!open) {
						setSourced(undefined);
						if (add) {
							void navigate({
								to: "/projects/$project/networks/$name/components/$type",
								params: { project, name: network, type },
								search: {},
								replace: true,
							});
						}
					}
				}}
				source={
					sourced && {
						...sourced,
						series: fields
							.filter(
								(field) => series[field.name]?.[sourced.row.key] !== undefined,
							)
							.map((field) => field.name),
					}
				}
				incoming={incoming}
				scope={{ project, network, framework }}
				baseVersion={versionId ?? ""}
				type={type}
				componentType={description.component_type}
				fields={fields}
				shownColumns={visible}
				rows={rows}
				targetsOf={(field) => referenceTargets(field.references, tokens)}
			/>
		</PageBody>
	);
}
