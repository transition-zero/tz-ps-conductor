import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type {
	ComponentOutputs,
	ComponentTypeDescription,
	ComponentTypeSummary,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useCallback, useEffect, useMemo } from "react";
import {
	COLUMN_VIEWS,
	type ColumnView,
	identityColumns,
	isIdentity,
	isSaved,
	matchingViews,
	savedColumns,
	savedViewId,
	viewColumns,
	withoutStatistics,
} from "@/features/components/column-views";
import { useColumnChoice } from "@/features/components/use-column-choice";
import {
	deleteView,
	renameView,
	rewriteViews,
	type SavedView,
	saveView,
	useTypeViews,
} from "@/features/components/use-saved-views";
import {
	defaultColumns,
	defaultOutputs,
	familyMember,
	inDeclaredOrder,
	isResultColumn,
	outputKeysOf,
	outputSeriesOf,
	outputValuesBeside,
	type TypeSeries,
	withOutputs,
} from "@/features/components/utils";
import type {
	ColumnViewsProps,
	PickedView,
} from "@/features/components/view-picker";
import type { DraftRow } from "@/features/drafts/draft";
import { networkOverviewQueryOptions } from "@/features/networks/utils";
import type { UsageEvents } from "@/features/product-tips/events";
import type { UsageGrid } from "@/features/product-tips/grid-usage";
import { track } from "@/features/product-tips/track";

const NO_VIEWS: readonly SavedView[] = [];

const VIEW_NAMES = {
	default: "default",
	essential: "essential",
	unitCommitment: "unit_commitment",
	modified: "modified",
	results: "results",
} as const satisfies Record<
	ColumnView | "default",
	UsageEvents["column_view_picked"]["view"]
>;

interface OfferedView {
	view: PickedView;
	columns: ReadonlySet<string> | undefined;
	// Why it cannot be picked; undefined where it can.
	reason: string | undefined;
}

export interface ColumnViewsSource {
	grid: UsageGrid;
	project: string;
	name: string;
	// The version asked for; undefined for the current one.
	version: string | undefined;
	framework: string;
	type: string;
	description: ComponentTypeDescription | undefined;
	typeItems: readonly ComponentTypeSummary[] | undefined;
	// The type's input fields, as `gridFields` lists them.
	fields: FieldDescription[];
	rows: readonly DraftRow[];
	// Each row as saved and as drafted.
	bodies: Parameters<typeof defaultColumns>[1];
	series: TypeSeries;
	// The rows' own version and the outputs read with them.
	versionId: string | undefined;
	outputs: ComponentOutputs | undefined;
	// Whether the table shows its rows, so the trigger may name a view.
	ready: boolean;
	// Columns drawn beside a field, counted as the field's.
	beside?: Readonly<Record<string, readonly unknown[]>>;
	// False while the table is not shown: the network is not read at the rows' version.
	enabled?: boolean;
}

/** `listed` is what the Columns popover offers; `visible` names the columns shown. */
export function useColumnViews({
	grid,
	project,
	name,
	version,
	framework,
	type,
	description,
	typeItems,
	fields,
	rows,
	bodies,
	series,
	versionId,
	outputs,
	ready,
	beside,
	enabled = true,
}: ColumnViewsSource) {
	const { t } = useLingui();
	const solved = outputs?.status === "succeeded";
	const drafted = useMemo(
		() =>
			new Set(
				rows.flatMap((row) => (row.status === undefined ? [] : [row.key])),
			),
		[rows],
	);
	const outputSeries = useMemo(() => outputSeriesOf(outputs), [outputs]);
	const outputKeys = useMemo(() => outputKeysOf(outputs), [outputs]);
	// The network read at the rows' version, so its run and time axis are theirs.
	const atRowsOptions = networkOverviewQueryOptions(project, name, versionId);
	const atRows = useQuery({
		...atRowsOptions,
		// Its own cache entry beside the current version, whose save reads it fresh.
		queryKey:
			version === undefined
				? [...atRowsOptions.queryKey, "at-rows"]
				: atRowsOptions.queryKey,
		enabled: enabled && versionId !== undefined,
	});
	const rowsNetwork =
		atRows.data !== undefined && atRows.data.version_id === versionId
			? atRows.data
			: undefined;
	const axis = rowsNetwork?.timesteps ?? undefined;
	const axisError =
		rowsNetwork === undefined && atRows.isError ? atRows.error : undefined;
	const withResults = useMemo(
		() =>
			description === undefined
				? []
				: withOutputs(description, fields, outputKeys),
		[description, fields, outputKeys],
	);
	const shownFields = solved ? withResults : fields;
	const shownSeries = useMemo(
		() => ({ ...outputSeries, ...series }),
		[outputSeries, series],
	);
	const listed = useMemo(
		() =>
			description === undefined
				? []
				: inDeclaredOrder(description, shownFields),
		[description, shownFields],
	);
	const defaults = useMemo(() => {
		const inputs = defaultColumns(fields, bodies, series);
		return solved && description !== undefined
			? new Set([
					...inputs,
					...defaultOutputs(description, withResults, inputs),
				])
			: inputs;
	}, [fields, bodies, series, solved, description, withResults]);
	const outputNames = useMemo(
		() =>
			new Set(
				withResults.filter((each) => each.is_output).map((each) => each.name),
			),
		[withResults],
	);
	const pinned = useMemo(
		() =>
			new Set(
				fields
					.filter((each) => each.required === true)
					.map((each) => each.name),
			),
		[fields],
	);
	const identity = useMemo(
		() => identityColumns(fields, typeItems),
		[fields, typeItems],
	);
	const listedNames = useMemo(
		() => new Set(shownFields.map((each) => each.name)),
		[shownFields],
	);
	const inIdentity = useCallback(
		(name: string) =>
			description !== undefined &&
			isIdentity(description, identity, listedNames, name),
		[description, identity, listedNames],
	);
	// Until the types are read, the identity columns are too many to judge a view by.
	const judged = description !== undefined && typeItems !== undefined;
	const [visible, choose, reveal, chosen, storedChoice] = useColumnChoice(
		framework,
		type,
		defaults,
		pinned,
		// `outputNames` lists the outputs only once the description is in.
		{
			names: outputNames,
			known: outputKeys.length > 0 && description !== undefined,
		},
		// A version with no solve lists none of the outputs Results stores.
		solved || description === undefined
			? undefined
			: {
					names: listedNames,
					identity,
					isResult: (name) => isResultColumn(description, name),
				},
		judged ? inIdentity : undefined,
	);
	const views = useMemo(() => {
		const source = {
			fields,
			rows: rows.map((row) => row.body),
			series,
			outputs: withResults.filter((each) => each.is_output),
			identity,
		};
		return COLUMN_VIEWS.map(
			(each) => [each, viewColumns(each, source)] as const,
		);
	}, [fields, rows, series, withResults, identity]);
	const solveFirst = t`Solve the network to see results.`;
	const savedViews = useTypeViews(framework, type);
	const holdsResults = (columns: ReadonlySet<string>) =>
		description !== undefined &&
		[...columns].some((name) => isResultColumn(description, name));
	const holdsListedInput = (columns: ReadonlySet<string>) =>
		[...columns].some((name) => listedNames.has(name) && !inIdentity(name));
	const holdsContent = useCallback(
		(name: string) =>
			description !== undefined &&
			savedColumns(description, [name]).size > 0 &&
			!inIdentity(name),
		[description, inIdentity],
	);
	const shownViews = useMemo(
		() =>
			judged
				? savedViews.filter(
						(view) => withoutStatistics(view, holdsContent) !== undefined,
					)
				: savedViews,
		[savedViews, judged, holdsContent],
	);
	// A person did not make this change, so storage refusing it is not told.
	useEffect(() => {
		if (
			judged &&
			savedViews.some((view) => withoutStatistics(view, holdsContent) !== view)
		)
			rewriteViews(framework, type, (view) =>
				withoutStatistics(view, holdsContent),
			);
	}, [judged, savedViews, framework, type, holdsContent]);
	// What picking each saved view stores: its own columns, without the required fields.
	const savedChoices = new Map<PickedView, ReadonlySet<string>>();
	const saved = shownViews.flatMap(({ name, columns }): OfferedView[] => {
		if (description === undefined) return [];
		const view = savedViewId(name);
		const kept = savedColumns(description, columns);
		if (columns.length > 0 && kept.size === 0)
			return [
				{
					view,
					columns: undefined,
					reason: t`This type no longer has any of its columns.`,
				},
			];
		const shows = new Set([...kept, ...pinned]);
		// As a stored choice of results with no input is set aside before a solve.
		const reason =
			!solved && holdsResults(shows) && !holdsListedInput(shows)
				? solveFirst
				: undefined;
		if (reason === undefined) savedChoices.set(view, kept);
		return [
			{ view, columns: reason === undefined ? shows : undefined, reason },
		];
	});
	const builtIn = views.flatMap(([view, columns]): OfferedView[] => {
		if (columns === undefined) return [];
		return [
			{
				view,
				columns,
				reason: view === "results" && !solved ? solveFirst : undefined,
			},
		];
	});
	const offered = [...builtIn, ...saved];
	const pickable = offered.flatMap(({ view, columns, reason }) =>
		reason === undefined && columns !== undefined
			? [[view, columns] as const]
			: [],
	);
	const matched = ready
		? matchingViews(chosen, visible, listedNames, pickable, [
				"default",
				defaults,
			])
		: undefined;
	// The export writes `name` too, which `fields` never holds.
	const besideCount = (shows: (field: string) => boolean) =>
		Object.entries(beside ?? {}).reduce(
			(count, [field, columns]) => count + (shows(field) ? columns.length : 0),
			0,
		);
	const countShown = (columns: ReadonlySet<string>) =>
		1 +
		shownFields.filter((each) => columns.has(each.name)).length +
		besideCount(
			(field) =>
				columns.has(field) && shownFields.some((each) => each.name === field),
		);
	const entries = [
		...offered.map(({ view, columns, reason }) =>
			reason === undefined && columns !== undefined
				? { view, count: countShown(columns) }
				: { view, count: undefined, reason },
		),
		{ view: "default" as const, count: countShown(defaults) },
	];
	const onPick = (picked: PickedView) => {
		choose(
			savedChoices.get(picked) ??
				pickable.find(([each]) => each === picked)?.[1],
			true,
		);
		track("column_view_picked", {
			grid,
			view: isSaved(picked) ? "saved" : VIEW_NAMES[picked],
		});
	};
	const onSave = (named: string, replacing?: SavedView) =>
		saveView(
			framework,
			type,
			named,
			// A choice set aside, as Results before a solve, is saved as it will show once
			// listed. A result is listed only on a solved version, and a port only while a
			// row holds it.
			[
				...(chosen === undefined && storedChoice !== undefined
					? storedChoice
					: visible),
			].filter(
				(each) =>
					listedNames.has(each) ||
					(description !== undefined &&
						(isResultColumn(description, each) ||
							familyMember(description, each) !== undefined)),
			),
			replacing,
			grid,
		);
	const picker: Omit<ColumnViewsProps, "disabled"> = {
		usage: { grid, componentType: type },
		matched,
		entries,
		saved: description === undefined ? NO_VIEWS : shownViews,
		onPick,
		onSave,
		onRename: (from, to, replacing) =>
			renameView(framework, type, from, to, replacing, grid),
		onDelete: (view) => deleteView(framework, type, view, grid),
	};
	const outputValues = useMemo(
		() => outputValuesBeside(outputs, drafted),
		[outputs, drafted],
	);
	return {
		solved,
		atRows,
		rowsNetwork,
		axis,
		axisError,
		outputSeries,
		shownSeries,
		shownFields,
		listed,
		visible,
		choose,
		reveal,
		countShown,
		outputValues,
		picker,
	};
}
