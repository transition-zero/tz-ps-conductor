import {
	CursorTextIcon,
	PlusIcon,
	SpinnerGapIcon,
} from "@phosphor-icons/react";
import {
	type QueryClient,
	type UseQueryResult,
	useQuery,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ComponentTypeDescription } from "@tz-ps-conductor/sdk/generated/model/componentTypeDescription";
import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getGetNetworkOutputSeriesIndexQueryOptions,
	getGetNetworkSeriesIndexSuspenseQueryOptions,
	getGetNetworkSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	getGetFrameworkComponentTypeSuspenseQueryOptions,
	getListFrameworkComponentTypesSuspenseQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { cn } from "cn";
import {
	type ReactNode,
	Suspense,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { overlayRows } from "#/features/components/draft/draft";
import {
	editSeriesDraft,
	loadDraft,
	useSeriesDraft,
} from "#/features/components/draft/store";
import { displayValue } from "#/features/components/format-value";
import {
	familyMember,
	isSeriesCapable,
} from "#/features/components/grid/grid-fields";
import { SetCellsDialog } from "#/features/components/grid/set-cells-dialog";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import { typeLabel } from "#/features/components/type-label";
import { useDraft } from "#/features/components/use-draft";
import { readProblem } from "#/features/forms/problem";
import { Mono } from "#/features/networks/time-axis-fields";
import { timestepLabel } from "#/features/networks/timesteps";
import { track } from "#/features/product-tips/track";
import { notFoundFrom } from "#/features/shell/shell-not-found";
import { LineChart } from "#/lib/chart/line-chart";
import {
	type CellRange,
	cellsOf,
	DataGrid,
	type DataGridColumn,
	type DataGridHandle,
	type DataGridMenuItem,
	type GridCell,
} from "#/lib/data-grid";
import { degreesOf, displayUnit, inDegrees } from "#/lib/display-unit";
import { formatCount, plural } from "#/lib/format-number";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Badge } from "#/ui/components/badge";
import { Button } from "#/ui/components/button";
import {
	PageBody,
	PageHeader,
	PageHeaderHeading,
	PageHeaderSubtitle,
	PageHeaderTitle,
} from "#/ui/components/page-header";
import { Pager } from "#/ui/components/pager";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { Skeleton } from "#/ui/components/skeleton";
import { readSeriesHeader } from "./csv";
import { exactFit, readAxis, readSeriesTable } from "./fit";
import { LoadSeriesDialog } from "./load-series-dialog";
import {
	isTimedPaste,
	pastedEdits,
	pastedFile,
	usePastedText,
} from "./pasted-file";
import {
	CELL_CLASSES,
	type Column,
	rowId,
	SeriesCellEditor,
	SeriesEditContext,
	type TimestepRow,
	timestepRows,
	ValueCell,
	withEditedValues,
} from "./series-cells";
import {
	axisFingerprint,
	badCells,
	editedSeries,
	extendedFloat,
	fallbackOf,
	invalidCells,
	type SeriesCells,
	withEdits,
	withValues,
} from "./series-draft";
import { CellProblems, RangeTools } from "./series-grid-tools";
import { attributeSeriesQueryOptions, versionParams } from "./series-read";
import {
	defaultAttribute,
	filterFields,
	matchRows,
	PAGE_SIZE,
	pageOf,
	type SeriesSetSearch,
	seriesFields,
} from "./series-set";
import { SeriesSetFilters } from "./series-set-filters";
import { isReadOnly, ReadOnlyBadge, ShownVersion } from "./shown-version";
import { useSeriesCellEditing } from "./use-series-cell-editing";
import {
	DownloadMatchedButton,
	ImportSheetButton,
} from "./wide-series-actions";

export const SERIES_SET =
	"/projects/$project/networks/$name/components/$type/series";

const indexQueryOptions = (
	project: string,
	network: string,
	version: string | undefined,
) =>
	getGetNetworkSeriesIndexSuspenseQueryOptions(
		project,
		network,
		versionParams(version),
	);

export async function loadSeriesSetPage(
	queryClient: QueryClient,
	project: string,
	network: string,
	type: string,
	{ attribute, version }: Pick<SeriesSetSearch, "attribute" | "version">,
): Promise<void> {
	try {
		const networkRead = queryClient.ensureQueryData(
			getGetNetworkSuspenseQueryOptions(
				project,
				network,
				versionParams(version),
			),
		);
		const independent = Promise.all([
			queryClient.ensureQueryData(
				getGetNetworkSuspenseQueryOptions(project, network),
			),
			queryClient.ensureQueryData(indexQueryOptions(project, network, version)),
		]);
		void queryClient.prefetchQuery(
			componentRowsQueryOptions(project, network, type, version),
		);
		// Keeps a failure here from going unhandled while the network read is awaited.
		independent.catch(() => undefined);
		const shown = await networkRead;
		const { framework } = shown;
		const typesRead = queryClient.ensureQueryData(
			getListFrameworkComponentTypesSuspenseQueryOptions(framework),
		);
		const descriptionRead = queryClient.ensureQueryData(
			getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
		);
		descriptionRead.catch(() => undefined);
		const types = await typesRead;
		if (!types.items.some((item) => item.url_token === type)) {
			throw notFound();
		}
		const [description, [, index]] = await Promise.all([
			descriptionRead,
			independent,
			loadDraft(project, network),
		]);
		if (attribute === undefined) {
			return;
		}
		const output = findOutput(description, attribute);
		if (output !== undefined) {
			void queryClient.prefetchQuery(
				outputIndexQueryOptions(
					project,
					network,
					type,
					output.name,
					index.version_id,
				),
			);
			return;
		}
		const field = findInputMember(description, attribute);
		if (field === undefined || !isSeriesCapable(field)) {
			throw notFound();
		}
	} catch (error) {
		throw notFoundFrom(error, { project, network });
	}
}

const isOutputSeries = (field: FieldDescription) =>
	field.is_output && field.series_support !== "none";

function findMember(
	description: ComponentTypeDescription,
	attribute: string | undefined,
): FieldDescription | undefined {
	return (
		description.fields.find((item) => item.name === attribute) ??
		(attribute === undefined
			? undefined
			: familyMember(description, attribute)?.field)
	);
}

function findOutput(
	description: ComponentTypeDescription,
	attribute: string | undefined,
): FieldDescription | undefined {
	const field = findMember(description, attribute);
	return field !== undefined && isOutputSeries(field) ? field : undefined;
}

function findInputMember(
	description: ComponentTypeDescription,
	attribute: string | undefined,
): FieldDescription | undefined {
	const field = findMember(description, attribute);
	return field !== undefined && isSeriesCapable(field) ? field : undefined;
}

const outputIndexQueryOptions = (
	project: string,
	network: string,
	type: string,
	attribute: string,
	version: string,
) =>
	getGetNetworkOutputSeriesIndexQueryOptions(project, network, {
		version,
		type: [type],
		attribute: [attribute],
	});

const NO_HELD: Record<string, number> = {};

export function AttributeSeriesPage({
	project,
	network,
	type,
	search,
}: {
	project: string;
	network: string;
	type: string;
	search: SeriesSetSearch;
}) {
	const { version } = search;
	const navigate = useNavigate();
	useEffect(() => track("series_view_opened"), []);
	const { data: networkRead } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network, versionParams(version)),
	);
	const { data: current } = useSuspenseQuery(
		getGetNetworkSuspenseQueryOptions(project, network),
	);
	const { framework } = networkRead;
	const { data: description } = useSuspenseQuery(
		getGetFrameworkComponentTypeSuspenseQueryOptions(framework, type),
	);
	const { data: index } = useSuspenseQuery(
		indexQueryOptions(project, network, version),
	);
	const inputs = useMemo(() => seriesFields(description), [description]);
	const solved = networkRead.results_run_id != null;
	const chosen =
		search.attribute ??
		(solved && inputs.length === 0
			? description.fields.find(isOutputSeries)?.name
			: undefined);
	const output = findOutput(description, chosen);
	const outputIndex = useQuery({
		...outputIndexQueryOptions(
			project,
			network,
			type,
			output?.name ?? "",
			index.version_id,
		),
		enabled: output !== undefined,
	});
	const outputHeld =
		(output && outputIndex.data?.series[type]?.[output.name]) || NO_HELD;
	const member = findInputMember(description, search.attribute);
	const extra = output ?? member;
	const fields = useMemo(
		() =>
			extra === undefined || inputs.some((item) => item.name === extra.name)
				? inputs
				: [...inputs, extra],
		[inputs, extra],
	);
	const pickable = useMemo(
		() =>
			solved
				? [
						...fields,
						...description.fields.filter(
							(item) =>
								isOutputSeries(item) &&
								!fields.some((listed) => listed.name === item.name),
						),
					]
				: fields,
		[solved, fields, description],
	);
	const typeHeld = useMemo(
		() =>
			output === undefined
				? index.series[type]
				: { ...index.series[type], [output.name]: outputHeld },
		[index, type, output, outputHeld],
	);
	const attribute = chosen ?? defaultAttribute(fields, typeHeld ?? {});
	const field = fields.find((item) => item.name === attribute);
	const held = (attribute && typeHeld?.[attribute]) || NO_HELD;
	const noun = typeLabel(type);
	const readOnly =
		field !== undefined &&
		isReadOnly(field, networkRead.version_id, current.version_id);

	const go = (next: SeriesSetSearch, replace = false) =>
		void navigate({
			to: SERIES_SET,
			params: { project, name: network, type },
			search: next,
			replace,
		});
	const refine = (change: Partial<SeriesSetSearch>, replace = false) => {
		const { page: _page, ...kept } = search;
		go(dropEmpty({ ...kept, ...change }), replace);
	};

	const header = (
		<PageHeader>
			<PageHeaderHeading>
				<PageHeaderTitle>
					<Mono>{attribute ?? "Series"}</Mono>
				</PageHeaderTitle>
				<PageHeaderSubtitle className="flex flex-wrap items-center gap-2">
					<Link
						to="/projects/$project/networks/$name"
						params={{ project, name: network }}
						className="text-link"
					>
						{network}
					</Link>
					<Badge
						variant="outline"
						className="font-mono"
						render={
							<Link
								to="/projects/$project/networks/$name/components/$type"
								params={{ project, name: network, type }}
							/>
						}
					>
						{type}
					</Badge>
					<span>
						{[
							field && displayUnit(field),
							`${formatCount(networkRead.timesteps?.length ?? 0)} timesteps`,
						]
							.filter(Boolean)
							.join(" · ")}
					</span>
					{readOnly && (
						<>
							<ReadOnlyBadge />
							{networkRead.version_id != null && (
								<ShownVersion
									project={project}
									network={network}
									versionId={networkRead.version_id}
								/>
							)}
						</>
					)}
				</PageHeaderSubtitle>
			</PageHeaderHeading>
		</PageHeader>
	);
	if (field === undefined) {
		return (
			<PageBody>
				{header}
				<p className="text-muted-foreground text-sm">
					{description.component_type} has no attribute that takes a series.
				</p>
			</PageBody>
		);
	}
	const attributePicker = (
		<AttributePicker
			fields={pickable}
			held={typeHeld ?? {}}
			chosen={field.name}
			onChoose={(next) => refine({ attribute: next })}
		/>
	);
	return (
		<Suspense
			fallback={
				<PageBody>
					{header}
					<div role="status" className="flex flex-col gap-3">
						<p className="flex items-center gap-2 font-medium text-sm">
							<SpinnerGapIcon
								aria-hidden="true"
								className="size-4 animate-spin"
							/>
							Loading {noun}…
						</p>
						<div className="flex flex-wrap items-end gap-3">
							{attributePicker}
							<Skeleton className="h-10 flex-1 border bg-foreground/8" />
						</div>
						<Skeleton className="min-h-72 w-full border bg-foreground/8" />
					</div>
				</PageBody>
			}
		>
			<SeriesSetRows
				project={project}
				network={network}
				type={type}
				search={search}
				description={description}
				networkRead={networkRead}
				current={current}
				field={field}
				held={held}
				heldRead={output === undefined ? undefined : outputIndex}
				indexVersion={index.version_id}
				header={header}
				attributePicker={attributePicker}
				refine={refine}
				go={go}
			/>
		</Suspense>
	);
}

function SeriesSetRows({
	project,
	network,
	type,
	search,
	description,
	networkRead,
	current,
	field,
	held,
	heldRead,
	indexVersion,
	header,
	attributePicker,
	refine,
	go,
}: {
	project: string;
	network: string;
	type: string;
	search: SeriesSetSearch;
	description: ComponentTypeDescription;
	networkRead: Network;
	current: Network;
	field: FieldDescription;
	held: Readonly<Record<string, number>>;
	heldRead: HeldRead | undefined;
	indexVersion: string;
	header: ReactNode;
	attributePicker: ReactNode;
	refine: (change: Partial<SeriesSetSearch>) => void;
	go: (next: SeriesSetSearch) => void;
}) {
	const { data: saved } = useSuspenseQuery(
		componentRowsQueryOptions(project, network, type, search.version),
	);
	const readOnly = isReadOnly(
		field,
		networkRead.version_id,
		current.version_id,
	);
	const draft = useDraft(project, network);
	const created = useMemo(
		() =>
			readOnly
				? []
				: overlayRows(draft, type, description.component_type, saved.items)
						.filter((row) => row.status === "created")
						.map((row) => row.body),
		[readOnly, draft, type, description, saved],
	);
	const createdNames = useMemo(
		() => new Set(created.map((body) => body.name)),
		[created],
	);
	const listed = useMemo(
		() => (created.length === 0 ? saved.items : [...saved.items, ...created]),
		[saved, created],
	);
	const filters = useMemo(
		() => filterFields(description, listed),
		[description, listed],
	);
	const whole = useSeriesDraft(project, network)?.draft?.values?.[type]?.[
		field.name
	];
	const draftHeld = useMemo(
		() =>
			readOnly
				? []
				: [...createdNames].filter((name) => whole?.[name] !== undefined),
		[readOnly, createdNames, whole],
	);
	const heldOrDrafted = useMemo(
		() => ({
			...held,
			...Object.fromEntries(draftHeld.map((name) => [name, 0])),
		}),
		[held, draftHeld],
	);
	const matched = useMemo(
		() => matchRows(listed, search, filters, heldOrDrafted),
		[listed, search, filters, heldOrDrafted],
	);
	const page = pageOf(matched, search.page);
	const matchedNames = useMemo(
		() =>
			matched.map((row) => row.name).filter((name) => !createdNames.has(name)),
		[matched, createdNames],
	);
	const matchedDrafted = useMemo(
		() =>
			matched.map((row) => row.name).filter((name) => createdNames.has(name)),
		[matched, createdNames],
	);
	const noun = typeLabel(type);
	return (
		<SeriesSetBoard
			key={`${type}/${field.name}`}
			project={project}
			name={network}
			network={networkRead}
			type={type}
			field={field}
			version={search.version}
			readOnly={readOnly}
			rows={page.rows}
			held={held}
			heldRead={heldRead}
			everyRow={saved.items}
			created={createdNames}
			indexVersion={indexVersion}
			matchedNames={matchedNames}
			matchedDrafted={matchedDrafted}
			componentType={description.component_type}
			header={header}
			filters={
				<div className="flex flex-wrap items-end gap-3">
					{attributePicker}
					<SeriesSetFilters
						noun={noun}
						filters={filters}
						search={search}
						matched={matched.length}
						total={listed.length}
						onChange={refine}
					/>
				</div>
			}
			pager={
				<SetPager
					noun={noun}
					page={page}
					matched={matched.length}
					holding={
						page.rows.filter((row) => heldOrDrafted[row.name] !== undefined)
							.length
					}
					onPage={(next) =>
						go(dropEmpty({ ...search, page: next > 1 ? next : undefined }))
					}
				/>
			}
		/>
	);
}

function dropEmpty(search: SeriesSetSearch): SeriesSetSearch {
	return Object.fromEntries(
		Object.entries(search).filter(
			([, value]) =>
				value !== undefined &&
				value !== "" &&
				!(typeof value === "object" && Object.keys(value).length === 0),
		),
	);
}

function AttributePicker({
	fields,
	held,
	chosen,
	onChoose,
}: {
	fields: readonly FieldDescription[];
	held: Readonly<Record<string, Readonly<Record<string, number>>>>;
	chosen: string;
	onChoose: (attribute: string) => void;
}) {
	const items = fields.map((field) => {
		const read = held[field.name];
		const count = Object.keys(read ?? {}).length;
		return {
			value: field.name,
			label: `${field.name} · ${
				read === undefined && field.is_output
					? "output"
					: count === 0
						? "none"
						: plural(count, "series", "series")
			}`,
		};
	});
	return (
		<div className="flex flex-col gap-1">
			<span aria-hidden="true" className="font-medium text-sm">
				Attribute
			</span>
			<Select
				value={chosen}
				items={items}
				onValueChange={(next) => {
					if (next !== null && next !== chosen) {
						onChoose(next);
					}
				}}
			>
				<SelectTrigger aria-label="Attribute" className="min-w-56">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{items.map((item) => (
						<SelectItem key={item.value} value={item.value}>
							{item.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

function SetPager({
	noun,
	page,
	matched,
	holding,
	onPage,
}: {
	noun: string;
	page: ReturnType<typeof pageOf>;
	matched: number;
	holding: number;
	onPage: (page: number) => void;
}) {
	const label = noun.charAt(0).toUpperCase() + noun.slice(1);
	return (
		<Pager
			label={`Pages of ${noun}`}
			page={page.page}
			pages={page.pages}
			step={`${PAGE_SIZE} ${noun}`}
			summary={
				matched === 0
					? `No ${noun} match`
					: `${label} ${formatCount(page.first + 1)} to ${formatCount(page.first + page.rows.length)} of ${formatCount(matched)} · ${formatCount(holding)} ${holding === 1 ? "holds" : "hold"} a series`
			}
			position={`Page ${formatCount(page.page)} of ${formatCount(page.pages)}`}
			onPage={onPage}
		/>
	);
}

const NO_EDITS: Record<string, SeriesCells> = {};

type HeldRead = Pick<UseQueryResult, "isPending" | "isError" | "error">;

function SeriesSetBoard({
	project,
	name,
	network,
	type,
	field,
	version,
	readOnly,
	rows: components,
	held,
	heldRead,
	everyRow,
	created,
	indexVersion,
	matchedNames,
	matchedDrafted,
	componentType,
	header,
	filters,
	pager,
}: {
	project: string;
	name: string;
	everyRow: readonly ComponentBody[];
	created: ReadonlySet<string>;
	indexVersion: string;
	matchedNames: readonly string[];
	matchedDrafted: readonly string[];
	componentType: string;
	header: ReactNode;
	filters: ReactNode;
	pager: ReactNode;
	network: Network;
	type: string;
	field: FieldDescription;
	version: string | undefined;
	readOnly: boolean;
	rows: readonly ComponentBody[];
	held: Readonly<Record<string, number>>;
	heldRead: HeldRead | undefined;
}) {
	const attribute = field.name;
	const holders = useMemo(
		() =>
			components
				.filter((row) => held[row.name] !== undefined)
				.map((row) => row.name),
		[components, held],
	);
	const isOutput = field.is_output;
	const size = { steps: (network.timesteps ?? []).length };
	const series = useQuery({
		...(isOutput
			? attributeSeriesQueryOptions(
					{
						project,
						network: name,
						type,
						attribute,
						version: indexVersion,
						components: holders,
					},
					size,
					true,
				)
			: attributeSeriesQueryOptions(
					{
						project,
						network: name,
						type,
						attribute,
						version,
						components: holders,
					},
					size,
				)),
		enabled: holders.length > 0,
	});
	const loaded = useSeriesDraft(project, name);
	const draft = loaded?.draft;
	const edits =
		(readOnly ? undefined : draft?.changes[type]?.[attribute]) ?? NO_EDITS;
	const whole = readOnly ? undefined : draft?.values?.[type]?.[attribute];
	const drafted = useMemo(
		() =>
			Object.fromEntries(
				Object.entries(whole ?? {})
					.filter(([component]) => created.has(component))
					.map(([component, values]) => [
						component,
						Array.from(values, extendedFloat),
					]),
			),
		[whole, created],
	);
	const read = series.data;
	const waiting =
		heldRead?.isPending === true || (holders.length > 0 && read === undefined);
	const failed = heldRead?.isError ? heldRead : series;
	const labels = read?.timesteps ?? network.timesteps ?? [];
	const sources = useMemo<Column[]>(
		() =>
			components.map((body) => ({
				component: body.name,
				held: read?.series[body.name] ?? drafted[body.name],
				fallback: isOutput ? undefined : fallbackOf(field, body[attribute]),
				degrees: inDegrees(field),
			})),
		[components, read, drafted, field, attribute, isOutput],
	);
	const rows = useMemo(
		() => timestepRows(labels, sources, edits),
		[labels, sources, edits],
	);
	const baseVersion =
		read?.version_id ??
		(holders.length === 0 ? (network.version_id ?? undefined) : undefined);
	const base = useMemo(
		() =>
			baseVersion === undefined
				? undefined
				: { version: baseVersion, axis: axisFingerprint(labels) },
		[baseVersion, labels],
	);
	const { history, write, clear, fillDown, editScope } = useSeriesCellEditing({
		project,
		network: name,
		type,
		attribute,
		base,
		rows,
		sources,
	});
	const lines = useMemo(
		() =>
			components.flatMap(({ name: component }) => {
				const values = read?.series[component] ?? drafted[component];
				return values === undefined
					? []
					: [
							{
								name: component,
								values: inDegrees(field)
									? degreesOf(withEditedValues(values, edits[component] ?? {}))
									: withEditedValues(values, edits[component] ?? {}),
							},
						];
			}),
		[read, drafted, components, edits, field],
	);
	const intoDraft = (component: string) => (values: ExtendedFloat[]) => {
		const at = draft?.baseVersion ?? network.version_id;
		if (at == null) {
			return;
		}
		const axis = axisFingerprint(network.timesteps ?? []);
		history.undoable(() =>
			editSeriesDraft(project, name, (current) =>
				withValues(
					current,
					{ version: at, axis },
					{ type, attribute, component },
					values,
				),
			),
		);
	};
	const axis = useMemo(
		() => readAxis(network.timesteps ?? []),
		[network.timesteps],
	);
	// Every column must name a different component on the page, so nothing is matched
	// by hand.
	const pasteIntoDraft = (text: string) => {
		const at = draft?.baseVersion ?? network.version_id;
		const table = readSeriesTable(text);
		const exact =
			"rows" in table && !waiting && loaded !== undefined
				? exactFit(table, axis)
				: undefined;
		// A component may be named `gas [MW]` beside `gas`, on this page or another, saved
		// or made in the draft, so a heading that could name either is left to the dialog.
		const names = new Set([
			...everyRow.map((body) => body.name),
			...created,
			...sources.map(({ component }) => component),
		]);
		const sourceOf = (header: string | undefined) => {
			if (header === undefined) {
				return undefined;
			}
			const unitless = readSeriesHeader(header).name;
			const name =
				names.has(header) && names.has(unitless) && header !== unitless
					? undefined
					: names.has(header)
						? header
						: unitless;
			return sources.find(({ component }) => component === name);
		};
		const named = exact?.map((column) => ({
			source: sourceOf(column.header),
			values: column.values,
		}));
		if (
			at == null ||
			named === undefined ||
			named.some(({ source }) => source === undefined) ||
			new Set(named.map(({ source }) => source?.component)).size !==
				named.length
		) {
			return false;
		}
		const changed = named.flatMap(({ source, values }) =>
			source === undefined
				? []
				: pastedEdits(
						source.component,
						values,
						editedSeries(
							source.held,
							labels.length,
							source.fallback,
							edits[source.component] ?? {},
						),
					),
		);
		if (changed.length > 0) {
			const base = {
				version: at,
				axis: axisFingerprint(network.timesteps ?? []),
			};
			history.undoable(() =>
				editSeriesDraft(project, name, (current) =>
					withEdits(current, base, type, attribute, changed),
				),
			);
		}
		toast(
			changed.length === 0
				? "The pasted values match the series."
				: `Pasted ${plural(changed.length, "changed value")} into the draft.`,
		);
		return true;
	};
	const [pastedSheet, setPastedSheet] = useState<File>();
	const takeSeries = (text: string) => {
		if (!pasteIntoDraft(text)) {
			setPastedSheet(pastedFile(text));
		}
	};
	const board = useRef<HTMLDivElement>(null);
	usePastedText(
		board,
		readOnly || labels.length === 0 ? undefined : takeSeries,
		true,
	);
	const takePaste = (text: string) => {
		if (!isTimedPaste(text, axis)) {
			return false;
		}
		takeSeries(text);
		return true;
	};
	const [adding, setAdding] = useState<ComponentBody>();
	const columns = useMemo<DataGridColumn<TimestepRow>[]>(
		() => [
			{
				colId: "timestep",
				headerName: "Timestep",
				valueGetter: ({ data }) =>
					data === undefined ? undefined : timestepLabel(data.label),
				exportValue: (row) => row.label,
				pinned: "left",
				width: 190,
				cellClass: "font-mono text-[0.8rem] text-muted-foreground",
			},
			...components.map((body): DataGridColumn<TimestepRow> => {
				const component = body.name;
				const holds =
					held[component] !== undefined || drafted[component] !== undefined;
				const fallback = isOutput
					? undefined
					: fallbackOf(field, body[attribute]);
				return {
					colId: component,
					headerName: component,
					headerSubtitle: [
						subtitleOf(body),
						holds
							? undefined
							: fallback === undefined
								? "no series"
								: `${displayValue(fallback)}, no series`,
					]
						.filter(Boolean)
						.join(" · "),
					...(!holds &&
						!readOnly && {
							headerEnd: (
								<Button
									variant="outline"
									size="xs"
									aria-label={`Add series for ${attribute} of ${component}`}
									onClick={() => setAdding(body)}
								>
									<PlusIcon data-icon="inline-start" />
									Add series
								</Button>
							),
						}),
					...(inDegrees(field) && {
						exportValue: (row: TimestepRow) =>
							row.cells[component]?.radians ??
							row.cells[component]?.text ??
							null,
					}),
					valueGetter: ({ data }) => data?.cells[component]?.text,
					cellRenderer: ValueCell,
					numeric: true,
					sortable: false,
					width: holds ? 170 : 250,
					editable: !readOnly,
					...(readOnly ? {} : { editor: SeriesCellEditor }),
					cellClass: (row) =>
						cn(row && CELL_CLASSES[row.cells[component]?.state ?? "empty"]),
				};
			}),
		],
		[components, held, drafted, field, attribute, readOnly, isOutput],
	);

	const [range, setRange] = useState<CellRange>();
	const grid = useRef<DataGridHandle>(null);
	const [goTo, setGoTo] = useState<GridCell>();
	const [setting, setSetting] = useState<CellRange>();
	const menuItems = (selected: CellRange): DataGridMenuItem[] =>
		readOnly
			? []
			: [
					{
						label: "Set selected cells…",
						icon: <CursorTextIcon />,
						onSelect: () => setSetting(selected),
					},
				];
	const shown = new Set(components.map(({ name }) => name));
	const problems = badCells(edits).filter(({ component }) =>
		shown.has(component),
	);
	const elsewhere = invalidCells(draft) - problems.length;
	const editedCount = Object.values(edits).reduce(
		(count, cells) => count + Object.keys(cells).length,
		0,
	);

	return (
		<>
			<PageBody ref={board}>
				{header}
				{filters}
				{failed.isError ? (
					<Alert variant="destructive">
						<AlertTitle>Could not read the series.</AlertTitle>
						<AlertDescription>
							{readProblem(failed.error)?.detail ?? "Try again later."}
						</AlertDescription>
					</Alert>
				) : waiting || (!readOnly && loaded === undefined) ? (
					<div role="status" className="flex flex-1 flex-col gap-3">
						<p className="flex items-center gap-2 font-medium text-sm">
							<SpinnerGapIcon
								aria-hidden="true"
								className="size-4 animate-spin"
							/>
							{`Loading ${isOutput ? "series" : plural(holders.length, "series", "series")}…`}
						</p>
						<Skeleton className="h-48 w-full border bg-foreground/8" />
						<Skeleton className="min-h-72 w-full flex-1 border bg-foreground/8" />
					</div>
				) : (
					<SeriesEditContext value={editScope}>
						{lines.length > 0 && (
							<figure className="rounded-lg border bg-muted p-3">
								<LineChart
									labels={labels}
									lines={lines}
									label={`${attribute} of the ${plural(lines.length, "component")} on this page that hold a series`}
									onStepClick={(step) =>
										setGoTo({
											rowId: String(step),
											colId: range?.colIds[0] ?? "timestep",
										})
									}
								/>
							</figure>
						)}
						<RangeTools
							range={range}
							grid={grid}
							{...(!readOnly && {
								editing: { history, onSet: setSetting, onFillDown: fillDown },
							})}
						/>
						{!readOnly && (
							<CellProblems
								cells={problems}
								labels={labels}
								elsewhere={elsewhere}
								onGoTo={({ component, index }) =>
									setGoTo({ rowId: String(index), colId: component })
								}
							/>
						)}
						<div className="flex min-h-72 flex-1 flex-col">
							<DataGrid
								handle={grid}
								aria-label="Series"
								key={`${project}/${name}/${type}/${attribute}`}
								columns={columns}
								rows={rows}
								rowId={rowId}
								focusCell={goTo}
								cellRange
								onCellRangeChange={setRange}
								menuItems={menuItems}
								{...(!readOnly && {
									onPaste: write,
									takePaste,
									onCellRangeClear: clear,
									onCellRangeFillDown: fillDown,
									onUndo: history.undo,
								})}
								actions={
									<>
										<DownloadMatchedButton
											network={network}
											type={type}
											field={field}
											matched={matchedNames}
											drafted={matchedDrafted}
											held={held}
											edits={edits}
											version={indexVersion}
										/>
										{!readOnly && (
											<ImportSheetButton
												network={network}
												type={type}
												componentType={componentType}
												field={field}
												components={everyRow}
												unsaved={[...created]}
												held={held}
												version={indexVersion}
												pasted={pastedSheet}
												onPastedClose={() => setPastedSheet(undefined)}
											/>
										)}
									</>
								}
								filterPlaceholder="Filter timesteps…"
								summary={
									editedCount === 0
										? undefined
										: `${plural(editedCount, "cell")} edited`
								}
								empty={
									<p className="text-muted-foreground text-sm">
										{name} has no time axis.
									</p>
								}
							/>
						</div>
					</SeriesEditContext>
				)}
				{pager}
			</PageBody>
			<SetCellsDialog
				open={setting !== undefined}
				onClose={() => setSetting(undefined)}
				onSet={(text) => {
					if (setting !== undefined) {
						write(cellsOf(setting, () => text));
					}
				}}
			/>
			{!readOnly && adding !== undefined && (
				<LoadSeriesDialog
					network={network}
					address={{
						project,
						network: name,
						type,
						attribute,
						component: adding.name,
					}}
					held={undefined}
					fallback={fallbackOf(field, adding[attribute])}
					{...(created.has(adding.name) && {
						intoDraft: intoDraft(adding.name),
					})}
					open
					onOpenChange={(open) => {
						if (!open) {
							setAdding(undefined);
						}
					}}
				/>
			)}
		</>
	);
}

function subtitleOf(body: ComponentBody): string | undefined {
	const bus = body.bus ?? body.node;
	return typeof bus === "string" ? bus : undefined;
}
