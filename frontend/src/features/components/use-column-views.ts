import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import type {
	ComponentOutputs,
	ComponentTypeDescription,
	ComponentTypeSummary,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import { useMemo, useState } from "react";
import {
	COLUMN_VIEWS,
	identityColumns,
	isIdentity,
	matchingViews,
	mayOffer,
	savedColumns,
	savedViewId,
	viewColumns,
} from "@/features/components/column-views";
import { useColumnChoice } from "@/features/components/use-column-choice";
import {
	deleteView,
	renameView,
	type SavedView,
	saveView,
	useTypeViews,
} from "@/features/components/use-saved-views";
import { useStatisticFields } from "@/features/components/use-statistic-fields";
import { useStatisticValues } from "@/features/components/use-statistic-values";
import {
	customColumn,
	defaultColumns,
	defaultOutputs,
	familyMember,
	inDeclaredOrder,
	isResultColumn,
	isStatisticName,
	outputKeysOf,
	outputSeriesOf,
	outputValuesBeside,
	statisticKind,
	type TypeSeries,
	withOutputs,
	withStatistics,
} from "@/features/components/utils";
import type {
	PickedView,
	ViewPickerProps,
} from "@/features/components/view-picker";
import type { DraftRow } from "@/features/drafts/draft";
import { networkOverviewQueryOptions } from "@/features/networks/utils";

const NO_COLUMNS: ReadonlySet<string> = new Set();
const NO_VIEWS: readonly SavedView[] = [];

interface OfferedView {
	view: PickedView;
	columns: ReadonlySet<string> | undefined;
	// Why it cannot be picked; undefined where it can.
	reason: string | undefined;
}

export interface ColumnViewsSource {
	project: string;
	name: string;
	// The version asked for; undefined for the current one.
	version: string | undefined;
	framework: string;
	type: string;
	componentType: string;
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
	// False while the table is not shown: nothing is read for its statistics.
	enabled?: boolean;
}

/**
 * `listed` is what the Columns popover offers; `columnFields` is what the grid draws and
 * an export of all its columns writes, leaving out a hidden statistic, which is never
 * read; `visible` names the columns shown.
 */
export function useColumnViews({
	project,
	name,
	version,
	framework,
	type,
	componentType,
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
	const outputValues = useMemo(
		() => outputValuesBeside(outputs, drafted),
		[outputs, drafted],
	);
	const outputSeries = useMemo(() => outputSeriesOf(outputs), [outputs]);
	const outputKeys = useMemo(() => outputKeysOf(outputs), [outputs]);
	// The network read at the rows' version, so its run and its custom statistics are
	// theirs; the last one stays listed while the next version's is read.
	const atRowsOptions = networkOverviewQueryOptions(project, name, versionId);
	const atRows = useQuery({
		...atRowsOptions,
		// Its own cache entry beside the current version, whose save reads it fresh.
		queryKey:
			version === undefined
				? [...atRowsOptions.queryKey, "statistics"]
				: atRowsOptions.queryKey,
		enabled: enabled && versionId !== undefined,
	});
	const [listedFrom, setListedFrom] = useState(atRows.data);
	if (atRows.data !== undefined && atRows.data !== listedFrom)
		setListedFrom(atRows.data);
	const statisticSource =
		atRows.data !== undefined && atRows.data.version_id === versionId
			? atRows.data
			: undefined;
	const axis = statisticSource?.timesteps ?? undefined;
	const axisError =
		statisticSource === undefined && atRows.isError ? atRows.error : undefined;
	const {
		fields: statisticFields,
		measuresKnown,
		measuresOff,
		measuresFailed,
		probe,
	} = useStatisticFields(
		framework,
		componentType,
		listedFrom?.derived_values,
		solved,
		enabled,
	);
	const withResults = useMemo(
		() =>
			description === undefined
				? []
				: [...withOutputs(description, fields, outputKeys), ...statisticFields],
		[description, fields, outputKeys, statisticFields],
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
				: [
						...inDeclaredOrder(
							description,
							shownFields.filter((each) => !isStatisticName(each.name)),
						),
						...shownFields.filter((each) => isStatisticName(each.name)),
					],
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
		() => identityColumns(fields, typeItems ?? []),
		[fields, typeItems],
	);
	const listedNames = useMemo(
		() => new Set(shownFields.map((each) => each.name)),
		[shownFields],
	);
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
		// A version with no solve lists none of the outputs Results or Statistics store.
		solved || description === undefined
			? undefined
			: {
					names: listedNames,
					identity,
					isResult: (name) => isResultColumn(description, name),
				},
	);
	const views = useMemo(() => {
		const source = {
			fields,
			rows: rows.map((row) => row.body),
			series,
			outputs: withResults.filter(
				(each) => each.is_output && !isStatisticName(each.name),
			),
			statistics: statisticFields,
			identity,
		};
		return COLUMN_VIEWS.map(
			(each) => [each, viewColumns(each, source)] as const,
		);
	}, [fields, rows, series, withResults, statisticFields, identity]);
	const solveFirst = t`Solve the network to see results.`;
	// The framework's measures, and the custom statistics of the rows' own version.
	const statisticsFailed =
		measuresFailed || (statisticSource === undefined && atRows.isError);
	const statisticsKnown =
		measuresKnown && statisticSource !== undefined && !statisticsFailed;
	const savedViews = useTypeViews(framework, type);
	const holdsResults = (columns: ReadonlySet<string>) =>
		description !== undefined &&
		[...columns].some((name) => isResultColumn(description, name));
	const inIdentity = (name: string) =>
		description !== undefined &&
		isIdentity(description, identity, listedNames, name);
	const holdsListedInput = (columns: ReadonlySet<string>) =>
		[...columns].some((name) => listedNames.has(name) && !inIdentity(name));
	const knownStatistics = {
		measures:
			measuresKnown && measuresOff === undefined && !measuresFailed
				? new Set(
						statisticFields
							.filter((each) => statisticKind(each.name) === "measure")
							.map((each) => each.name),
					)
				: undefined,
		custom:
			statisticSource === undefined
				? undefined
				: new Set(
						(statisticSource.derived_values ?? []).map((each) =>
							customColumn(each.name),
						),
					),
	};
	// As the built-in Statistics view is, where its own columns are all statistics.
	const statisticsReason = () => {
		if (measuresOff !== undefined) return measuresOff;
		if (!solved) return solveFirst;
		if (statisticsFailed) return t`Couldn't read the statistics.`;
		return statisticsKnown ? undefined : t`Loading…`;
	};
	// What picking each saved view stores: its own columns, without the required fields.
	const savedChoices = new Map<PickedView, ReadonlySet<string>>();
	const saved = savedViews.flatMap(({ name, columns }): OfferedView[] => {
		if (description === undefined) return [];
		const view = savedViewId(name);
		const kept = savedColumns(description, columns, knownStatistics);
		if (columns.length > 0 && kept.size === 0)
			return [
				{
					view,
					columns: undefined,
					reason: t`This type no longer has any of its columns.`,
				},
			];
		const shows = new Set([...kept, ...pinned]);
		const beyond = [...shows].filter((each) => !inIdentity(each));
		const reason =
			beyond.length > 0 && beyond.every(isStatisticName)
				? statisticsReason()
				: // As a stored choice of results with no input is set aside before a solve.
					!solved && holdsResults(shows) && !holdsListedInput(shows)
					? solveFirst
					: undefined;
		if (reason === undefined) savedChoices.set(view, kept);
		return [
			{ view, columns: reason === undefined ? shows : undefined, reason },
		];
	});
	const builtIn = views.flatMap(([view, columns]): OfferedView[] => {
		const statistics = view === "statistics";
		if (statistics && measuresOff !== undefined)
			return [{ view, columns, reason: measuresOff }];
		if (columns === undefined && (!statistics || statisticsKnown)) return [];
		if ((statistics || view === "results") && !solved)
			return [{ view, columns, reason: solveFirst }];
		if (statistics && statisticsFailed)
			return [{ view, columns, reason: t`Couldn't read the statistics.` }];
		return [
			{
				view,
				columns,
				reason: statistics && !statisticsKnown ? t`Loading…` : undefined,
			},
		];
	});
	const offered = [...builtIn, ...saved];
	const pickable = offered.flatMap(({ view, columns, reason }) =>
		reason === undefined && columns !== undefined
			? [[view, columns] as const]
			: [],
	);
	// A stored statistic is not listed yet, so the choice would read as another view.
	const statisticsPending =
		solved &&
		measuresOff === undefined &&
		!statisticsFailed &&
		!statisticsKnown &&
		[...visible].some(isStatisticName);
	const matched =
		ready && !statisticsPending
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
	const onPick = (picked: PickedView) =>
		choose(
			savedChoices.get(picked) ??
				pickable.find(([each]) => each === picked)?.[1],
			true,
		);
	const onSave = (named: string, replacing?: SavedView) =>
		saveView(
			framework,
			type,
			named,
			// A choice set aside, as Results before a solve, is saved as it will show once
			// listed. A result is listed only on a solved version, a statistic only once
			// the statistics are read, and a port only while a row holds it.
			[
				...(chosen === undefined && storedChoice !== undefined
					? storedChoice
					: visible),
			].filter((each) =>
				listedNames.has(each)
					? true
					: isStatisticName(each)
						? mayOffer(each, knownStatistics)
						: description !== undefined &&
							(isResultColumn(description, each) ||
								familyMember(description, each) !== undefined),
			),
			replacing,
		);
	const picker: Omit<ViewPickerProps, "disabled"> = {
		matched,
		entries,
		saved: description === undefined ? NO_VIEWS : savedViews,
		onPick,
		onSave,
		onRename: (from, to, replacing) =>
			renameView(framework, type, from, to, replacing),
		onDelete: (view) => deleteView(framework, type, view),
	};
	const networkRef = useMemo(() => ({ project, name }), [project, name]);
	// A chosen statistic counts before it is listed, as only that read lists it.
	const showsStatistic = solved && [...visible].some(isStatisticName);
	const waitingOnNetwork = showsStatistic && statisticSource === undefined;
	// A chosen built-in measure is listed only once the framework's measures are read.
	const waitingOnMeasures =
		showsStatistic &&
		!measuresKnown &&
		[...visible].some((each) => statisticKind(each) === "measure");
	const networkFailure = atRows.error;
	const read = enabled && solved;
	const statistics = useStatisticValues({
		runId: read ? (statisticSource?.results_run_id ?? undefined) : undefined,
		solved: read && statisticSource !== undefined,
		sourceErrors: [waitingOnNetwork ? networkFailure : null],
		versionId,
		network: networkRef,
		componentType,
		fields: statisticFields,
		measuresKnown,
		probe,
		shown: read ? visible : NO_COLUMNS,
	});
	const statisticsWait =
		statistics.loading ||
		waitingOnMeasures ||
		(waitingOnNetwork && networkFailure === null);
	const shownOutputs = useMemo(
		() => withStatistics(outputValues, drafted, statistics.values),
		[outputValues, drafted, statistics.values],
	);
	// A hidden statistic is never read, so it has no column for an export of all of them.
	const columnFields = useMemo(
		() =>
			shownFields.filter(
				(each) => !isStatisticName(each.name) || visible.has(each.name),
			),
		[shownFields, visible],
	);
	return {
		solved,
		atRows,
		statisticSource,
		axis,
		axisError,
		outputSeries,
		shownSeries,
		shownFields,
		listed,
		columnFields,
		visible,
		choose,
		reveal,
		countShown,
		shownOutputs,
		statisticsWait,
		picker,
	};
}
