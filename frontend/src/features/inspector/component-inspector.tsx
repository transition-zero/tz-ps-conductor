import { useLingui } from "@lingui/react/macro";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { notFound, useBlocker, useNavigate } from "@tanstack/react-router";
import { getListComponentsQueryOptions } from "@tz-ps-conductor/sdk/generated/components/components";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model";
import { getGetNetworkSeriesIndexQueryOptions } from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import {
	ErrorBoundary,
	ErrorBoundaryFallback,
} from "@/components/error-boundary";
import {
	ComponentPanel,
	type PanelMode,
} from "@/features/component-panel/component-panel";
import { DiscardDialog } from "@/features/component-panel/discard-dialog";
import { namesCarrier } from "@/features/component-panel/panel-fields";
import { useBeforeUnload } from "@/features/component-panel/use-before-unload";
import { useTypeName } from "@/features/component-panel/use-type-name";
import { trackingApplied } from "@/features/components/track-edits";
import type { EditScope } from "@/features/components/use-edit-scope";
import { useTypeEditScope } from "@/features/components/use-type-edit-scope";
import { useTypeReferences } from "@/features/components/use-type-references";
import {
	canStartSeries,
	carrierColours,
	draftOnlySeries,
	gridFields,
	referenceFields,
	stepsOf,
	type TypeSeries,
	withSeries,
} from "@/features/components/utils";
import {
	type DraftRow,
	overlayRows,
	withoutShadowed,
} from "@/features/drafts/draft";
import { seriesPart } from "@/features/drafts/record";
import { seriesAt, seriesPartAt } from "@/features/drafts/series-draft";
import { readDraft } from "@/features/drafts/store";
import { useDraft } from "@/features/drafts/use-draft";
import { useDraftAccess } from "@/features/drafts/use-draft-access";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useStaleDraft } from "@/features/drafts/use-stale-draft";
import { singular } from "@/features/drafts/utils";
import {
	type InspectorTarget,
	useInspector,
} from "@/features/inspector/use-inspector";
import { ReadFailed } from "@/features/networks/read-failed";
import {
	networkOverviewQueryOptions,
	typeNoun,
	typeNounOne,
} from "@/features/networks/utils";
import { seriesPageLink } from "@/features/shell/tab-links";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { trapTab } from "@/lib/trap-tab";
import { Button } from "@/ui/button";
import { Drawer, DrawerContent } from "@/ui/drawer";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

const NO_SERIES: TypeSeries = {};
const NO_FIELDS: FieldDescription[] = [];
const VIEWPORT = '[data-slot="scroll-area-viewport"]';

const keepFocus = (node: HTMLElement | null) => {
	if (document.activeElement === document.body)
		node?.closest("aside")?.focus({ preventScroll: true });
};

const focusPanel = (popup: HTMLElement | null) =>
	popup?.querySelector<HTMLElement>("aside")?.focus({ preventScroll: true });

export function ComponentInspector() {
	const { t } = useLingui();
	const target = useInspector((state) => state.target);
	const shown = useInspector((state) => state.shown);
	const closed = useInspector((state) => state.closed);
	if (shown === null) return null;
	return createPortal(
		<Drawer
			open={target !== null}
			modal={false}
			disablePointerDismissal
			swipeDirection="right"
			onOpenChange={(next, { reason }) => {
				if (!next && reason === "swipe") target?.onClose();
			}}
			onOpenChangeComplete={(open) => {
				if (!open) closed();
			}}
		>
			<DrawerContent
				ref={focusPanel}
				container={shown.container}
				role="presentation"
				initialFocus={false}
				finalFocus={false}
				className="w-90 rounded-xl border shadow-float @max-sm:start-0 @max-sm:w-auto"
			>
				<ErrorBoundary
					key={`${shown.type}/${shown.component}`}
					fallback={(error, reset) => (
						<ErrorBoundaryFallback
							title={t`This component could not be shown`}
							hint={t`Try again, or close it.`}
							error={error}
							onRetry={reset}
						>
							<Button variant="outline" size="sm" onClick={shown.onClose}>
								{t`Close`}
							</Button>
						</ErrorBoundaryFallback>
					)}
				>
					<ComponentInspectorPanel target={shown} />
				</ErrorBoundary>
			</DrawerContent>
		</Drawer>,
		shown.container,
	);
}

function ComponentInspectorPanel({ target }: { target: InspectorTarget }) {
	const { t } = useLingui();
	const navigate = useNavigate();
	const title = useId();
	const rows = useQuery({
		...getListComponentsQueryOptions(target.project, target.name, target.type, {
			version: target.version,
		}),
		staleTime: "static",
		gcTime: Number.POSITIVE_INFINITY,
		placeholderData: keepPreviousData,
	});
	const { types, description, typeItems, tokens } = useTypeReferences(
		target.framework,
		target.type,
	);
	const carriers = useQuery({
		...getListComponentsQueryOptions(target.project, target.name, "carriers", {
			version: target.version,
		}),
		staleTime: "static",
		gcTime: Number.POSITIVE_INFINITY,
		placeholderData: keepPreviousData,
		enabled: description.data?.fields.some(namesCarrier) ?? false,
	});
	const series = useQuery({
		...getGetNetworkSeriesIndexQueryOptions(target.project, target.name, {
			version: target.version,
			type: [target.type],
			component: [target.component],
		}),
		staleTime: "static",
		placeholderData: keepPreviousData,
	});
	const saved = series.data?.series[target.type] ?? NO_SERIES;
	const typeName = useTypeName(target.type, description.data?.component_type);
	const setUnsaved = useInspector((state) => state.setUnsaved);
	const record = useDraftRecord(
		target.project,
		target.name,
		target.pinned === undefined && target.held === undefined,
	);
	// The draft's series count only on the version shown.
	const part = seriesPartAt(
		seriesPart(target.held ?? record),
		series.data?.version_id ?? "",
		undefined,
	);
	const held = useMemo(
		() =>
			withSeries(saved, draftOnlySeries(saved, part, target.type, undefined)),
		[saved, part, target.type],
	);
	const live = useDraft(
		target.project,
		target.name,
		target.pinned === undefined && target.held === undefined,
	);
	const draft = target.held ?? live;
	const componentType = description.data?.component_type;
	const colours = useMemo(
		() => carrierColours(draft, carriers.data?.items ?? []),
		[carriers.data, draft],
	);
	// A rename elsewhere in the draft reaches the fields that name it, as on the
	// Components tab.
	const references = useMemo(
		() =>
			description.data === undefined || typeItems === undefined
				? undefined
				: { fields: referenceFields(description.data), tokens },
		[description.data, typeItems, tokens],
	);
	const items = rows.data?.items;
	const overlaid = useMemo(
		() =>
			items === undefined || componentType === undefined
				? undefined
				: withoutShadowed(
						overlayRows(draft, target.type, componentType, items, references),
					),
		[draft, target.type, componentType, items, references],
	);
	const row = useMemo(() => {
		if (overlaid === undefined) return undefined;
		return (
			overlaid.find((each) => each.key === target.component) ??
			overlaid.find(
				(each) =>
					each.status === "created" && each.body.name === target.component,
			)
		);
	}, [overlaid, target.component]);
	const fields = useMemo(
		() =>
			description.data && row
				? gridFields(description.data, [row.body], held)
				: NO_FIELDS,
		[description.data, row, held],
	);
	const versionId = rows.data?.version_id;
	const atRows = useQuery({
		...networkOverviewQueryOptions(target.project, target.name, versionId),
		enabled: versionId !== undefined,
	});
	const hasAxis =
		atRows.data?.version_id === versionId &&
		(atRows.data?.timesteps?.length ?? 0) > 0;
	const scopeRows = useMemo(
		() =>
			items === undefined || versionId === undefined
				? undefined
				: { items, version: versionId },
		[items, versionId],
	);
	const scope = useTypeEditScope({
		project: target.project,
		name: target.name,
		version: target.pinned,
		framework: target.framework,
		type: target.type,
		fields,
		rows: scopeRows,
	});
	// The form and Apply wait for the series of the version the rows are of.
	const upToDate = scope !== undefined && series.data?.version_id === versionId;
	// The row as the form opened it; undefined in view mode.
	const [editRow, setEditRow] = useState<DraftRow>();
	// Remounts the form, so it seeds again from the row an Apply or a Discard left.
	const [opened, setOpened] = useState(0);
	const [allGroups, setAllGroups] = useState<ReadonlySet<string>>(new Set());
	// A reseed remounts the form's scroll area, which is put back where the form had it.
	const scrolled = useRef(0);
	const reseeded = useCallback((node: HTMLElement | null) => {
		keepFocus(node);
		const viewport = node?.querySelector(VIEWPORT);
		if (viewport) viewport.scrollTop = scrolled.current;
	}, []);
	// A stale draft writes onto its own base, so it is re-applied before anything edits.
	const stale = useStaleDraft(
		target.project,
		target.name,
		target.pinned === undefined,
	);
	// The form seeds once, so it waits for the framework's types its references need.
	const editable =
		target.pinned === undefined &&
		target.held === undefined &&
		stale === undefined &&
		upToDate &&
		typeItems !== undefined &&
		types.error === null &&
		row !== undefined &&
		row.status !== "created" &&
		row.status !== "deleted";
	// What the form seeds from, its series included: by content, as the draft rebuilds
	// every row on any change.
	const seedOf = (each: DraftRow) =>
		JSON.stringify([
			each.status,
			each.changed,
			each.body,
			fields.map((field) => [
				field.name,
				Object.hasOwn(held, field.name) &&
					Object.hasOwn(held[field.name] ?? {}, each.key),
				stepsOf(held, field.name, each.key) ?? null,
				seriesAt(part?.removed, {
					type: target.type,
					attribute: field.name,
					component: each.key,
				}) !== undefined,
			]),
		]);
	const [seededFrom, setSeededFrom] = useState<string>();
	if (editable && editRow === undefined) {
		setEditRow(row);
		setSeededFrom(seedOf(row));
	}
	const unsaved = useInspector((state) => state.unsaved);
	// With nothing typed, the form follows its component: it goes when the component
	// does, opens at an earlier version, a Save holds it or the draft goes stale, and
	// seeds again when the draft or a new version changes it, as Undo does.
	if (
		editRow !== undefined &&
		!unsaved &&
		(row === undefined ||
			target.pinned !== undefined ||
			target.held !== undefined ||
			stale !== undefined ||
			row.status === "created" ||
			row.status === "deleted" ||
			(upToDate && seedOf(row) !== seededFrom))
	) {
		setEditRow(undefined);
		setOpened((count) => count + 1);
	}
	// The scope the form last had, kept while a refresh takes `scope` away, so the form
	// stays mounted and keeps its input.
	const [heldScope, setHeldScope] = useState<EditScope>();
	const reads = useDraftAccess() === "reader";
	if (reads && editRow !== undefined) setEditRow(undefined);
	const panelScope = editRow === undefined ? undefined : (scope ?? heldScope);
	const liveRowOf = (edited: DraftRow) =>
		withoutShadowed(
			overlayRows(
				readDraft(target.project, target.name),
				target.type,
				componentType ?? "",
				items ?? [],
				references,
			),
		).find((each) => each.key === edited.key);
	if (panelScope !== heldScope) setHeldScope(panelScope);
	const appliedScope = useMemo(
		() => panelScope && trackingApplied(panelScope, "inspector"),
		[panelScope],
	);
	const asking = useInspector((state) => state.asking !== null);
	useBeforeUnload(unsaved);
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) =>
			useInspector.getState().unsaved &&
			(current.pathname !== next.pathname ||
				(current.search as { selected?: string }).selected !==
					(next.search as { selected?: string }).selected),
		withResolver: true,
		enableBeforeUnload: false,
	});
	// A reader has dropped the edit this guarded, so what waited on it goes ahead; a
	// blocked navigation wins over a queued action, as with Discard.
	useEffect(() => {
		if (!reads) return;
		if (blocker.status === "blocked") {
			useInspector.setState({ unsaved: false, asking: null });
			blocker.proceed?.();
		} else useInspector.getState().discard();
	}, [reads, blocker]);
	// An Apply that lands calls the `leave` of the render that clicked it, so `leave`
	// reads the blocker through a ref to see Back pressed while it waited.
	const blockerRef = useRef(blocker);
	blockerRef.current = blocker;
	// Reseeds the form and runs what waits on Discard your input?, as Discard does and as an
	// Apply that lands does, leaving nothing to discard. One runs one navigation, and the
	// blocked one wins.
	const leave = () => {
		setEditRow(undefined);
		setOpened((count) => count + 1);
		const current = blockerRef.current;
		if (current.status === "blocked") {
			useInspector.setState({ unsaved: false, asking: null });
			current.proceed?.();
		} else useInspector.getState().discard();
	};

	if (
		isApiNotFound(rows.error) &&
		!(
			target.pinned === undefined &&
			problemOf(rows.error)?.type === "/problems/version-not-found"
		)
	)
		throw notFound();
	// Only the draft's references need the framework's types, and an earlier version
	// shows no draft.
	const drafted = target.pinned === undefined;
	const error =
		rows.error ??
		description.error ??
		(drafted ? types.error : null) ??
		series.error;
	const status = (children: ReactNode): PanelMode => ({
		kind: "status",
		type: target.type,
		name: target.component,
		body: children,
	});
	const draftCues = (each: DraftRow) => {
		const notes: string[] = [];
		const removed = new Set(
			fields
				.map((field) => field.name)
				.filter(
					(attribute) =>
						seriesAt(part?.removed, {
							type: target.type,
							attribute,
							component: each.key,
						}) !== undefined,
				),
		);
		return {
			notes,
			removed,
			...(each.body.name !== each.key && { savedAs: each.key }),
		};
	};

	let mode: PanelMode;
	let state: string;
	// A form holding input outlasts a refresh that fails or finds the component gone, so
	// its input is kept and Apply says what became of the component.
	if (
		editRow !== undefined &&
		panelScope !== undefined &&
		(unsaved || !error)
	) {
		state = "edit";
		const { removed, ...cues } = draftCues(editRow);
		mode = {
			kind: "edit",
			row: editRow,
			...cues,
			drafted: new Set([...editRow.changed, ...removed]),
		};
	} else if (error) {
		state = "error";
		mode = status(
			<ReadFailed
				error={error}
				className="p-4"
				onRetry={() => {
					if (rows.error) void rows.refetch();
					if (description.error) void description.refetch();
					if (series.error) void series.refetch();
					if (types.error) void types.refetch();
				}}
			/>,
		);
	} else if (
		rows.data === undefined ||
		description.data === undefined ||
		(drafted && typeItems === undefined) ||
		series.data === undefined
	) {
		state = "loading";
		mode = status(
			<div className="flex flex-col gap-3 p-4">
				<Skeleton className="h-4 w-24" />
				<Skeleton className="h-7.5" />
				<Skeleton className="h-7.5" />
				<Skeleton className="h-7.5" />
			</div>,
		);
	} else if (row === undefined) {
		state = "missing";
		mode = status(
			<Empty>
				<EmptyHeader>
					<EmptyTitle>{t`Component not found`}</EmptyTitle>
					<EmptyDescription>
						{t`${typeName} "${target.component}" no longer exists.`}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>,
		);
	} else {
		state = `${target.component}@${rows.data.version_id}/${series.data.version_id}`;
		const cues = draftCues(row);
		if (row.status === "deleted") cues.notes.push(t`Deleted in the draft`);
		if (row.status === "created")
			cues.notes.push(t`Added in the draft; edit it in Components`);
		mode = { kind: "view", row, ...cues };
	}

	return (
		<aside
			tabIndex={-1}
			aria-labelledby={title}
			onScrollCapture={(event) => {
				if (
					mode.kind === "edit" &&
					event.target instanceof Element &&
					event.target.matches(VIEWPORT)
				)
					scrolled.current = event.target.scrollTop;
			}}
			onKeyDown={(event) => {
				if (event.key === "Tab") {
					const modal = event.currentTarget.closest<HTMLElement>(
						'[aria-modal="true"]',
					);
					if (modal) trapTab(modal, event);
				}
				if (event.key !== "Escape") return;
				event.stopPropagation();
				if (mode.kind !== "edit") target.onClose();
				// The form's own Escape runs `onCancel`.
				else if (!(event.target as HTMLElement).closest("form"))
					useInspector.getState().guard(target.onClose);
			}}
			className="flex min-h-0 flex-1 flex-col outline-none"
		>
			{/* Each seed of the form, and the view giving way to it, keeps focus in the panel. */}
			<div
				key={`${opened}/${mode.kind === "edit"}`}
				ref={reseeded}
				className="contents"
			>
				<ComponentPanel
					mode={mode}
					description={description.data}
					fields={fields}
					series={held}
					colours={colours}
					headingId={title}
					typeName={typeName}
					onClose={target.onClose}
					closeContainer={target.container}
					bodyKey={state}
					bodyRef={keepFocus}
					footer={
						target.pinned === undefined ? undefined : (
							<p className="text-foreground-secondary text-xs">
								{t`An earlier version is read-only.`}
							</p>
						)
					}
					editing={appliedScope}
					writable={upToDate && stale === undefined}
					noun={{
						one: typeNounOne(target.type) ?? singular(componentType ?? ""),
						other: typeNoun(target.type),
					}}
					liveRow={liveRowOf}
					onOpenSeries={(edited, field) =>
						void navigate(
							seriesPageLink(target.project, target.name, null, target.type, {
								attribute: field.name,
								name: edited.body.name,
								component: edited.body.name,
							}),
						)
					}
					onAddSeries={
						upToDate && stale === undefined && hasAxis
							? (edited, field) => {
									// The form keeps its input, with the reason, when the draft has
									// since moved the row out of reach of a series.
									const live = liveRowOf(edited);
									const refusal =
										live === undefined || live.status === "deleted"
											? t`The component is no longer available.`
											: canStartSeries(field, live)
												? undefined
												: t`The component can no longer take a series.`;
									if (refusal !== undefined) {
										toast.add({
											title: t`The series was not added`,
											description: refusal,
											type: "warning",
										});
										return;
									}
									void navigate(
										seriesPageLink(
											target.project,
											target.name,
											null,
											target.type,
											{
												attribute: field.name,
												name: edited.body.name,
												component: edited.body.name,
											},
										),
									);
								}
							: undefined
					}
					onUnsavedChange={setUnsaved}
					allGroups={allGroups}
					onAllGroupsChange={(group, all) =>
						setAllGroups((current) => {
							if (current.has(group) === all) return current;
							const next = new Set(current);
							if (all) next.add(group);
							else next.delete(group);
							return next;
						})
					}
					onDone={leave}
					onCancel={() => useInspector.getState().guard(target.onClose)}
					standing
				/>
			</div>
			<DiscardDialog
				open={asking || blocker.status === "blocked"}
				onKeep={() => {
					useInspector.getState().keep();
					blocker.reset?.();
				}}
				onDiscard={leave}
			/>
		</aside>
	);
}
