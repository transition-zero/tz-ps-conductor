import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
	editComponentsWithFormData,
	editComponentsWithJson,
	getListComponentsQueryOptions,
} from "@tz-ps-conductor/sdk/generated/components/components";
import type {
	ComponentBatch,
	ComponentBody,
	ComponentTypeDescription,
	ComponentTypeSummaryPage,
	Network,
	Error as Problem,
	SeriesPatch,
	WriteWarning,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getGetNetworkQueryOptions,
	getGetNetworkVersionQueryOptions,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	updateNetworkSeries,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	componentTypeQueryOptions,
	deletedMessage,
	deletedReferenceIn,
	gridFields,
	requiredEmpty,
	requiredMessage,
	tickId,
} from "@/features/components/utils";
import {
	constraintRows,
	constraintsAfter,
} from "@/features/constraints/constraint-draft";
import { customConstraintsType } from "@/features/constraints/constraint-fields";
import {
	type CreateEntry,
	type Draft,
	deletedBy,
	type EntryKey,
	emptyDraft,
	toBatch,
	type UpdateEntry,
} from "@/features/drafts/draft";
import {
	announceSaved,
	holdHandover,
	writeRefusal,
	writesNetwork,
} from "@/features/drafts/draft-lock";
import {
	afterBatch,
	componentPart,
	constraintPart,
	type DraftRecord,
	restsOn,
	seriesPart,
} from "@/features/drafts/record";
import {
	changedSeries,
	type SeriesDraft,
} from "@/features/drafts/series-draft";
import {
	clearSaved,
	draftKey,
	draftLife,
	draftsSettled,
	readDraftRecord,
} from "@/features/drafts/store";
import {
	refusalReason,
	refusedKinds,
	sentKinds,
	seriesWritten,
	trackSaveRefused,
	trackVersionSaved,
} from "@/features/drafts/track-save";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { useReapplyDraft } from "@/features/drafts/use-reapply-draft";
import {
	type OpenedSave,
	type SaveSent,
	useSaveVersion,
} from "@/features/drafts/use-save-version";
import {
	type BatchRefusal,
	changeCount,
	draftPatch,
	invalidCellProblems,
	mapBatchProblem,
	suggestTitle,
} from "@/features/drafts/utils";
import { FloatingField } from "@/features/forms/floating-field";
import {
	isStale,
	typeLabel,
	typeSingularLabel,
} from "@/features/networks/utils";
import { type Chosen, type Post, SolveForm } from "@/features/runs/solve-form";
import { isApiNotFound, problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { FieldError } from "@/ui/field";
import { PlusIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import { Textarea } from "@/ui/textarea";
import { toast } from "@/ui/toast";

// `draft` and `series` are the parts the refused save was given, compared by identity
// to tell whether either has changed since.
type Outcome =
	| {
			kind: "refused";
			draft: Draft | undefined;
			series: SeriesDraft | undefined;
			constraints: Draft | undefined;
			refusals: BatchRefusal[];
			form?: string[];
	  }
	| { kind: "failed"; messages: string[] };

// A batch holds at least one operation or the constraints, so a draft of series alone
// is written by the series route, with the batch's title and description.
type Write =
	| { route: "batch"; batch: ComponentBatch; series: SeriesPatch | undefined }
	| { route: "series"; batch: ComponentBatch; series: SeriesPatch };

const SHOWN_WARNINGS = 5;

type Parts = {
	draft: Draft | undefined;
	series: SeriesDraft | undefined;
	constraints: Draft | undefined;
};

// The component and constraint changes as one list, as the title counts them.
const withConstraints = (
	draft: Draft | undefined,
	constraints: Draft | undefined,
): Draft | undefined =>
	constraints === undefined
		? draft
		: {
				baseVersion: constraints.baseVersion,
				entries: [...(draft?.entries ?? []), ...constraints.entries],
			};

const tokensOf = (typeList: ComponentTypeSummaryPage | undefined) =>
	new Map(
		(typeList?.items ?? []).map((each) => [
			each.component_type,
			each.url_token,
		]),
	);

const unique = <T,>(items: readonly T[], key: (item: T) => string): T[] => [
	...new Map(items.map((item) => [key(item), item])).values(),
];

const refusalKey = (refusal: BatchRefusal) =>
	`${refusal.entry.type}/${refusal.entry.name}/${refusal.field}/${refusal.message}`;

type SavedVersion = {
	version: string;
	saved: boolean;
	// Settles once the saved version's notice is shown.
	announced?: Promise<void>;
};

const isOpen = (opened: OpenedSave | null): opened is OpenedSave =>
	opened !== null && useSaveVersion.getState().network === opened;

// Shared structurally by the query client, so a memo keyed on it holds while no read
// changes.
function readsOf<T>(
	results: readonly { data: T | undefined; isError: boolean }[],
) {
	return {
		data: results.map((each) => each.data),
		reading: results.map((each) => each.data === undefined && !each.isError),
		failed: results.map((each) => each.data === undefined && each.isError),
	};
}

// Only what a caller needs of a save, so a cleared draft is not kept alive.
function sentOf(record: DraftRecord): SaveSent {
	return {
		baseVersion: record.baseVersion,
		// A cascading delete takes the components that required it too.
		moved: (componentPart(record)?.entries ?? []).flatMap((entry) =>
			entry.op === "delete"
				? [
						{ type: entry.type, name: entry.name },
						...(entry.cascade
							? entry.referrers.map(({ type, name }) => ({ type, name }))
							: []),
					]
				: entry.op === "update" && typeof entry.patch.name === "string"
					? [{ type: entry.type, name: entry.name }]
					: [],
		),
	};
}

export function SaveVersionDialog() {
	const network = useSaveVersion((state) => state.network);
	const [busy, setBusy] = useState(false);
	const [solving, setSolving] = useState(false);
	const [shown, setShown] = useState(network);
	if (shown !== network) {
		setShown(network);
		setBusy(false);
		setSolving(false);
	}
	const locked = busy || solving;
	// Each acts only while the dialog that sent is open, so a late answer cannot unlock
	// or close another.
	const onBusyChange = useCallback(
		(next: boolean) => {
			if (isOpen(network)) setBusy(next);
		},
		[network],
	);
	const onSolvingChange = useCallback(
		(next: boolean) => {
			if (isOpen(network)) setSolving(next);
		},
		[network],
	);
	const onDone = useCallback(() => {
		if (network !== null) useSaveVersion.getState().close(network);
	}, [network]);
	const page = useParams({ strict: false });
	// The shell stays mounted, so Back can leave the network the draft belongs to; Save
	// would then write to a network no longer shown.
	const elsewhere =
		network !== null &&
		(network.project !== page.project ||
			network.name !== page.name ||
			page.version !== undefined);
	useEffect(() => {
		if (elsewhere && !locked) onDone();
	}, [elsewhere, locked, onDone]);
	const sending = useRef(locked);
	useLayoutEffect(() => {
		sending.current = locked;
	}, [locked]);
	useEffect(
		() => () => {
			const opened = useSaveVersion.getState().network;
			if (opened !== null && !sending.current)
				useSaveVersion.getState().close(opened);
		},
		[],
	);
	return (
		<Dialog
			open={network !== null}
			onOpenChange={(next) => {
				if (!next && !locked) onDone();
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!locked}>
				{network && (
					<SaveVersionDialogBody
						key={`${network.project}/${network.name}/${network.solve}`}
						project={network.project}
						name={network.name}
						solve={network.solve}
						chosen={network.chosen}
						busy={busy}
						onBusyChange={onBusyChange}
						onSolvingChange={onSolvingChange}
						onDone={onDone}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

// A field the draft holds as a series is filled, as the grid shows it.
function emptyRequired(
	creates: readonly CreateEntry[],
	described: (type: string) => ComponentTypeDescription | undefined,
	series: SeriesDraft | undefined,
): BatchRefusal[] {
	const held = new Set(
		changedSeries(series).flatMap((each) =>
			each.removed
				? []
				: [JSON.stringify([each.type, each.component, each.attribute])],
		),
	);
	return creates.flatMap((entry) =>
		(described(entry.type)?.fields ?? [])
			.filter(
				(field) =>
					requiredEmpty(field, entry.body) &&
					!held.has(JSON.stringify([entry.type, entry.name, field.name])),
			)
			.map((field) => ({
				entry: { type: entry.type, name: entry.name },
				field: field.name,
				message: requiredMessage(field),
				part: undefined,
			})),
	);
}

// A constraint the draft adds with a required field blank, as Add a row leaves its
// expression; spaces alone are blank, as the panel takes them. It is named by its
// create's id, as the grid knows it.
function emptyConstraints(part: Draft | undefined): BatchRefusal[] {
	const { fields } = customConstraintsType();
	return (part?.entries ?? []).flatMap((entry) =>
		entry.op !== "create"
			? []
			: fields
					.filter(
						(field) =>
							field.required === true &&
							String(entry.body[field.name] ?? "").trim() === "",
					)
					.map((field) => ({
						entry: { type: entry.type, name: entry.id ?? entry.name },
						shownName: entry.name,
						field: field.name,
						message: requiredMessage(field),
						part: undefined,
					})),
	);
}

function SaveVersionDialogBody({
	project,
	name,
	solve,
	chosen,
	busy,
	onBusyChange,
	onSolvingChange,
	onDone,
}: {
	project: string;
	name: string;
	solve: boolean;
	chosen: Chosen | undefined;
	busy: boolean;
	onBusyChange: (busy: boolean) => void;
	onSolvingChange: (solving: boolean) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const record = useDraftRecord(project, name);
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const framework = network.data?.framework ?? "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: framework !== "",
	});
	const liveId = network.data?.version_id ?? "";
	// What the network was at when the save was sent: the version it writes is read once,
	// for the toast, and a second reader unmounting would cancel that read.
	const [currentId, setCurrentId] = useState(liveId);
	const current = useQuery({
		...getGetNetworkVersionQueryOptions(project, name, currentId),
		enabled: currentId !== "",
	});
	const names = useMemo(
		() =>
			new Map(
				(types.data?.items ?? []).map((each) => [
					each.url_token,
					each.component_type,
				]),
			),
		[types.data],
	);
	const draft = componentPart(record);
	const series = seriesPart(record);
	const constraints = constraintPart(record);
	// A create a cascade takes is not sent, so nothing of it is read or checked.
	const written = useMemo(
		() =>
			draft === undefined
				? []
				: draft.entries.filter(
						(entry): entry is CreateEntry | UpdateEntry =>
							entry.op !== "delete" && deletedBy(draft, entry) === undefined,
					),
		[draft],
	);
	const creates = useMemo(
		() => written.filter((entry) => entry.op === "create"),
		[written],
	);
	const writtenTypes = useMemo(
		() => [...new Set(written.map((entry) => entry.type))],
		[written],
	);
	const described = useQueries({
		queries: writtenTypes.map((type) => ({
			...componentTypeQueryOptions(framework, type),
			enabled: framework !== "",
		})),
		combine: readsOf,
	});
	const descriptionOf = useMemo(
		() => new Map(writtenTypes.map((type, at) => [type, described.data[at]])),
		[writtenTypes, described.data],
	);
	// An update's type is waited on only while the draft deletes something it could
	// name; a create's always, for its required fields.
	const deletes =
		draft?.entries.some((entry) => entry.op === "delete") ?? false;
	const waited = new Set(
		(deletes ? written : creates).map((entry) => entry.type),
	);
	// Each type's typed required references, a field or a port family, read once.
	const typedOf = useMemo(
		() =>
			new Map(
				[...descriptionOf].map(([type, description]) => [
					type,
					description === undefined
						? []
						: [
								...description.fields.map((field) => ({
									matches: (attribute: string) => attribute === field.name,
									references: field.references,
								})),
								...description.port_families.map((family) => {
									const pattern = new RegExp(family.pattern);
									return {
										matches: (attribute: string) => pattern.test(attribute),
										references: family.references,
									};
								}),
							].flatMap(({ matches, references }) =>
								references?.kind === "component" &&
								references.strength === "required" &&
								typeof references.type_from_field === "string"
									? [{ matches, typeField: references.type_from_field }]
									: [],
							),
				]),
			),
		[descriptionOf],
	);
	// The saved rows of each update that writes a typed required reference, or the type
	// field of one: they hold the half of the pair the patch leaves out.
	const updatedTypes = useMemo(
		() => [
			...new Set(
				written
					.filter(
						(entry) =>
							entry.op === "update" &&
							(typedOf.get(entry.type) ?? []).some(
								({ matches, typeField }) =>
									typeField in entry.patch ||
									Object.keys(entry.patch).some(matches),
							),
					)
					.map((entry) => entry.type),
			),
		],
		[written, typedOf],
	);
	const savedRows = useQueries({
		queries: updatedTypes.map((type) => ({
			...getListComponentsQueryOptions(project, name, type, {
				version: draft?.baseVersion ?? "",
			}),
			enabled: deletes && draft !== undefined,
		})),
		combine: readsOf,
	});
	const savedByKey = useMemo(
		() =>
			new Map(
				updatedTypes.flatMap((type, at) =>
					(savedRows.data[at]?.items ?? []).map(
						(body) => [JSON.stringify([type, body.name]), body] as const,
					),
				),
			),
		[updatedTypes, savedRows.data],
	);
	// The check of references to deleted components finds each referenced type through
	// the type list: without it, nothing would be found deleted.
	const typeListNeeded =
		deletes &&
		[...descriptionOf.values()].some((description) =>
			[
				...(description?.fields ?? []),
				...(description?.port_families ?? []),
			].some(
				({ references }) =>
					references?.kind === "component" &&
					references.strength === "required",
			),
		);
	const typeListUnread =
		typeListNeeded && types.data === undefined && types.isError;
	const typesReading =
		writtenTypes.some(
			(type, at) => waited.has(type) && described.reading[at] === true,
		) ||
		(deletes && savedRows.reading.some((each) => each)) ||
		(typeListNeeded && types.data === undefined && !types.isError);
	const unread = deletes
		? updatedTypes.filter((_, at) => savedRows.failed[at] === true)
		: [];
	const undescribed = writtenTypes.filter(
		(type, at) => waited.has(type) && described.failed[at] === true,
	);
	// A type the draft only changes is told with the rows it changes.
	const createdTypes = new Set(creates.map((entry) => entry.type));
	const changedUndescribed = undescribed.filter(
		(type) => !createdTypes.has(type),
	);
	const addedUndescribed = undescribed.filter((type) => createdTypes.has(type));
	const networkUnread =
		creates.length > 0 && network.data === undefined && network.isError;
	const empty = [
		...emptyRequired(creates, (type) => descriptionOf.get(type), series),
		...emptyConstraints(constraints),
	];
	const tokens = useMemo(
		() =>
			new Map(
				(types.data?.items ?? []).map((each) => [
					each.component_type,
					each.url_token,
				]),
			),
		[types.data],
	);
	const gone: BatchRefusal[] = useMemo(() => {
		if (draft === undefined || !deletes) return [];
		const deletedReference = deletedReferenceIn(tokens, draft);
		return written.flatMap((entry) => {
			const own = entry.op === "create" ? entry.body : entry.patch;
			const values =
				entry.op === "create"
					? own
					: {
							...savedByKey.get(JSON.stringify([entry.type, entry.name])),
							...own,
						};
			const description = descriptionOf.get(entry.type);
			// With the port members the entry writes, as the grid lists them.
			const fields =
				description === undefined
					? []
					: gridFields(description, [values as ComponentBody], {});
			return fields.flatMap((field) => {
				const typeField = field.references?.type_from_field;
				if (
					!(field.name in own) &&
					!(typeof typeField === "string" && typeField in own)
				)
					return [];
				const named = deletedReference(field, values);
				return named === undefined
					? []
					: [
							{
								entry: { type: entry.type, name: entry.name },
								field: field.name,
								message: deletedMessage(i18n, named),
								part: undefined,
							},
						];
			});
		});
	}, [draft, deletes, written, descriptionOf, savedByKey, tokens, i18n]);
	const form = useForm({
		defaultValues: { title: undefined as string | undefined, description: "" },
	});
	const typed = useStore(form.store, (state) => state.values.title);
	// What the save sent, kept once it landed: the draft it cleared no longer says.
	const [landed, setLanded] = useState<{
		title: string;
		count: number;
		saved: boolean;
	}>();
	// Taken from the toast's read, since another reader of that version leaving would
	// cancel it.
	const [writtenNumber, setWrittenNumber] = useState<number>();
	const title =
		landed?.title ??
		typed ??
		suggestTitle(i18n, withConstraints(draft, constraints), series, names);
	const [describing, setDescribing] = useState(false);
	const [titleProblem, setTitleProblem] = useState<string>();
	const [outcome, setOutcome] = useState<Outcome>();
	const post = useRef<Post>({ key: crypto.randomUUID() });
	const sending = useRef(false);
	// Set once the save landed, so a solve that failed after it solves that version
	// when tried again rather than saving a second time.
	const saved = useRef<SavedVersion>(undefined);
	// The draft the last save read and sent.
	const sentRecord = useRef<DraftRecord>(undefined);
	// Moved on by each save and by closing, so a type list that answers late links the
	// refusals only of the save still shown.
	const attempt = useRef(0);
	useEffect(
		() => () => {
			attempt.current += 1;
		},
		[],
	);
	if (landed === undefined && currentId !== liveId) setCurrentId(liveId);
	const count = landed?.count ?? changeCount(record);
	const failed = t`Could not save the version. Try again.`;
	// Rests on another version than the current one; the 412 path covers what this
	// tab has not seen yet.
	const stale =
		record !== undefined &&
		currentId !== "" &&
		saved.current === undefined &&
		!restsOn(record, currentId);

	// A draft another tab discards while the save is sent waits for its answer.
	useEffect(() => {
		if (record === undefined && saved.current === undefined && !sending.current)
			onDone();
	}, [record, onDone]);

	useEffect(() => {
		if (!stale || busy || sending.current) return;
		onDone();
		useReapplyDraft.getState().open({ project, name });
	}, [stale, busy, onDone, project, name]);

	const refuse = (
		error: unknown,
		sources: readonly EntryKey[],
		sent: Draft,
		sentSeries: SeriesPatch | undefined,
		parts: Parts,
		sentConstraints: readonly { key: string; name: string }[],
	) => {
		const problem = problemOf(error);
		if (problem === null || problem === undefined) {
			setOutcome({ kind: "failed", messages: [failed] });
			return;
		}
		const show = (typeList: ComponentTypeSummaryPage | undefined) =>
			showRefusal(
				problem,
				typeList,
				sources,
				sent,
				sentSeries,
				parts,
				sentConstraints,
			);
		const reason = refusalReason(problem.type);
		const report = (typeList: ComponentTypeSummaryPage | undefined) => {
			if (problem.type === "/problems/invalid-uploaded-series") {
				trackSaveRefused(["series"], reason);
				return;
			}
			const mapped = mapBatchProblem(
				problem,
				sources,
				sent,
				tokensOf(typeList),
				sentSeries,
				parts.series,
				sentConstraints,
			);
			// A refusal of the title alone is shown on the title, not as a refused kind.
			if (
				mapped.refusals.length === 0 &&
				mapped.title !== undefined &&
				mapped.form === undefined
			)
				return;
			trackSaveRefused(refusedKinds(mapped.refusals, parts), reason);
		};
		// A location by type and name is read through the type list. Until it answers,
		// the server's messages are shown, so the dialog is not held on it.
		const listed = getListFrameworkComponentTypesQueryOptions(framework);
		const typeList =
			framework === "" ? undefined : queryClient.getQueryData(listed.queryKey);
		const warm = framework === "" || typeList !== undefined;
		show(typeList);
		if (warm) {
			report(typeList);
			return;
		}
		const sentBy = attempt.current;
		// Reported though the dialog has gone on: the server refused the save either way.
		void queryClient.ensureQueryData(listed).then(
			(answered) => {
				report(answered);
				if (attempt.current === sentBy) show(answered);
			},
			() => {
				report(undefined);
				if (attempt.current === sentBy) show(undefined);
			},
		);
	};

	const showRefusal = (
		problem: Partial<Problem>,
		typeList: ComponentTypeSummaryPage | undefined,
		sources: readonly EntryKey[],
		sent: Draft,
		sentSeries: SeriesPatch | undefined,
		parts: Parts,
		sentConstraints: readonly { key: string; name: string }[],
	) => {
		const mapped = mapBatchProblem(
			problem,
			sources,
			sent,
			tokensOf(typeList),
			sentSeries,
			parts.series,
			sentConstraints,
		);
		// Go to cell opens the Components route, which cannot load without the type list.
		if (typeList === undefined) {
			const messages = problem.errors?.length
				? problem.errors.map((each) => each.message)
				: [problem.detail || failed];
			setOutcome({ kind: "failed", messages: [...new Set(messages)] });
			return;
		}
		setTitleProblem(mapped.title);
		if (mapped.refusals.length === 0) {
			setOutcome(
				mapped.title !== undefined && mapped.form === undefined
					? undefined
					: {
							kind: "failed",
							messages: mapped.form ?? [problem.detail || failed],
						},
			);
			return;
		}
		if (readDraftRecord(project, name) !== undefined) {
			useSaveVersion
				.getState()
				.refuse(draftKey(project, name), mapped.refusals);
		}
		setOutcome({
			kind: "refused",
			...parts,
			refusals: mapped.refusals,
			form: mapped.form,
		});
	};

	// The network's version as the cache holds it now, not as the dialog last drew it.
	const liveVersion = () =>
		queryClient.getQueryData<Network>(getGetNetworkQueryKey(project, name))
			?.version_id;
	// `emptied` is the version a draft found empty at the save rests on: nothing to write.
	const settle = (emptied?: string) => {
		if (!sending.current) return undefined;
		sending.current = false;
		useSaveVersion
			.getState()
			.settleSave(
				draftKey(project, name),
				saved.current?.saved === true ? saved.current.version : null,
				{
					...(saved.current?.saved === false
						? { kept: saved.current.version }
						: emptied !== undefined && { kept: emptied }),
					...(sentRecord.current !== undefined && {
						sent: sentOf(sentRecord.current),
					}),
				},
			);
		onBusyChange(false);
		return undefined;
	};

	const refusedStale = (parts: Parts) => {
		trackSaveRefused(sentKinds(parts), "stale");
		void invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
		onDone();
		useReapplyDraft.getState().open({ project, name });
		return settle();
	};

	const clearDraft = async (
		sentRecord: DraftRecord,
		life: string | undefined,
		wrote: boolean,
	) => {
		if ((await clearSaved(project, name, sentRecord, life)) !== "refused")
			return;
		toast.add({
			title: t`The draft was not cleared.`,
			description: wrote
				? t`The version saved, but this browser kept the old draft. Discard it if it comes back.`
				: t`Nothing changed, but this browser kept the old draft. Discard it if it comes back.`,
			type: "warning",
		});
	};

	// Kept so a solve that fails next can be tried again on the base version.
	const nothingToSave = (version: string): SavedVersion => {
		saved.current = { version, saved: false };
		setLanded({ title, count: 0, saved: false });
		return saved.current;
	};

	// With `toSolve`, a draft with no component edits left resolves to its base version
	// to solve instead of closing the dialog. `saved` is whether a batch landed.
	const save = (toSolve = false): Promise<SavedVersion | undefined> =>
		holdHandover(project, name, () => saveNow(toSolve));

	const saveNow = async (
		toSolve: boolean,
	): Promise<SavedVersion | undefined> => {
		if (saved.current !== undefined) return saved.current;
		if (record === undefined || sending.current) return undefined;
		if (stale) return undefined;
		sending.current = true;
		attempt.current += 1;
		onBusyChange(true);
		useSaveVersion.getState().setSaving(draftKey(project, name));
		// A rename still reading what names it lands in the draft first, so the batch
		// carries it.
		const flushed = await draftsSettled().then(
			() => true,
			() => false,
		);
		if (!flushed) {
			setOutcome({
				kind: "failed",
				messages: [
					t`Could not finish storing your draft. Nothing was saved, and your draft is kept.`,
				],
			});
			return settle();
		}
		const settled = readDraftRecord(project, name);
		sentRecord.current = settled;
		const life = draftLife(project, name);
		if (settled === undefined) {
			// Kept only where it is still the network's version; else no version is known.
			settle(
				record.baseVersion === liveVersion() ? record.baseVersion : undefined,
			);
			if (toSolve) return nothingToSave(record.baseVersion);
			onDone();
			return undefined;
		}
		const parts: Parts = {
			draft: componentPart(settled),
			series: seriesPart(settled),
			constraints: constraintPart(settled),
		};
		if (
			parts.draft === undefined &&
			parts.series === undefined &&
			parts.constraints === undefined
		) {
			settle(
				settled.baseVersion === liveVersion() ? settled.baseVersion : undefined,
			);
			if (toSolve) return nothingToSave(settled.baseVersion);
			onDone();
			return undefined;
		}
		// A create that landed while the save waited was not checked by the rendered gate.
		const settledCreates = (parts.draft?.entries ?? []).filter(
			(entry) => entry.op === "create",
		);
		const described = (type: string) =>
			queryClient.getQueryData(
				componentTypeQueryOptions(framework, type).queryKey,
			);
		if (settledCreates.some((entry) => described(entry.type) === undefined))
			return settle();
		const emptyComponents =
			emptyRequired(settledCreates, described, parts.series).length > 0;
		const emptyConstraint = emptyConstraints(parts.constraints).length > 0;
		if (emptyComponents || emptyConstraint) {
			trackSaveRefused(
				[
					...(emptyComponents ? (["components"] as const) : []),
					...(emptyConstraint ? (["constraints"] as const) : []),
				],
				"required",
			);
			return settle();
		}
		const sent = parts.draft ?? emptyDraft(settled.baseVersion);
		const { batch, sources } = toBatch(
			sent,
			(
				form.state.values.title ??
				suggestTitle(
					i18n,
					withConstraints(parts.draft, parts.constraints),
					parts.series,
					names,
				)
			).trim(),
			form.state.values.description,
		);
		const fail = (messages: string[]) => {
			setOutcome({ kind: "failed", messages });
			return settle();
		};
		const movedOn = async (): Promise<boolean | undefined> => {
			const latest = await queryClient
				.fetchQuery({
					...getGetNetworkQueryOptions(project, name),
					staleTime: 0,
				})
				.catch(() => undefined);
			return latest && latest.version_id !== settled.baseVersion;
		};
		const unchecked = () =>
			fail([t`Could not check the latest version. Your draft is kept.`]);
		if (!restsOn(settled, settled.baseVersion)) return refusedStale(parts);
		// The list the draft leaves is built on the constraints the base holds, read afresh.
		// A refusal at a constraint the batch leaves as saved is mapped by the base's list.
		let sentConstraints: { key: string; name: string }[] = (
			network.data?.constraints ?? []
		).map(({ name: each }) => ({ key: each, name: each }));
		if (parts.constraints !== undefined) {
			const latest = await queryClient
				.fetchQuery({
					...getGetNetworkQueryOptions(project, name),
					staleTime: 0,
				})
				.catch(() => undefined);
			if (latest === undefined) return unchecked();
			if (latest.version_id !== settled.baseVersion) return refusedStale(parts);
			const held = latest.constraints ?? [];
			batch.constraints = constraintsAfter(parts.constraints, held);
			sentConstraints = constraintRows(parts.constraints, held)
				.filter((row) => row.status !== "deleted")
				.map((row) => ({ key: tickId(row), name: String(row.body.name) }));
		}
		// Keyed as the draft is, to mark what the save sent; `patch` is keyed as the
		// batch leaves the components.
		let sentSeries: SeriesPatch | undefined;
		let patch: SeriesPatch | undefined;
		if (parts.series !== undefined) {
			let built: Awaited<ReturnType<typeof draftPatch>>;
			try {
				built = await draftPatch(
					queryClient,
					{ project, name, framework },
					parts.series,
					parts.draft,
				);
			} catch (error) {
				// A read at a base version that is gone fails as not found.
				if (isApiNotFound(error) && (await movedOn()))
					return refusedStale(parts);
				return fail([
					problemOf(error)?.detail || t`Could not read the series to save.`,
				]);
			}
			if ("stale" in built) return refusedStale(parts);
			if ("problems" in built) {
				trackSaveRefused(["series"], "series_invalid");
				return fail(built.problems);
			}
			if (Object.keys(built.patch).length > 0) {
				sentSeries = built.patch;
				patch =
					parts.draft === undefined
						? built.patch
						: afterBatch(built.patch, parts.draft);
			}
		}
		const nothingChanged = async () => {
			saved.current = { version: settled.baseVersion, saved: false };
			setLanded({
				title: batch.title ?? title,
				count: changeCount(settled),
				saved: false,
			});
			setOutcome(undefined);
			setTitleProblem(undefined);
			await clearDraft(settled, life, false);
			useSaveVersion.getState().refuse(draftKey(project, name), []);
			toast.add({ title: t`Nothing changed.`, type: "success" });
			return saved.current;
		};
		const write: Write | undefined =
			batch.operations.length > 0 || batch.constraints !== undefined
				? { route: "batch", batch, series: patch }
				: patch === undefined
					? undefined
					: { route: "series", batch, series: patch };
		try {
			if (write === undefined) {
				const moved = await movedOn();
				if (moved === undefined) return unchecked();
				if (moved) return refusedStale(parts);
				return await nothingChanged();
			}
			// Another tab can steal the lock while the reads above wait.
			if (!writesNetwork(project, name))
				return fail([writeRefusal(project, name)]);
			const written = await send(write, settled.baseVersion);
			// The current version back means the save changed nothing; a newer one without
			// a new version means another writer already made this change.
			if (written.version_id === settled.baseVersion)
				return await nothingChanged();
			if (!written.created) return refusedStale(parts);
			saved.current = { version: written.version_id, saved: true };
			trackVersionSaved({
				batch,
				sources,
				series: written.changed?.length ?? seriesWritten(sentSeries),
				seriesTypes: Object.keys(sentSeries ?? {}),
				constraints: parts.constraints?.entries.length ?? 0,
			});
			setLanded({
				title: batch.title ?? title,
				count: changeCount(settled),
				saved: true,
			});
			setOutcome(undefined);
			setTitleProblem(undefined);
			// What is left of the draft stays on its base, to be re-applied.
			await clearDraft(settled, life, true);
			useSaveVersion.getState().refuse(draftKey(project, name), []);
			// Not awaited: it waits on every active query under the network, and the
			// draft is already cleared.
			void invalidatePath(queryClient, getGetNetworkQueryKey(project, name)[0]);
			void invalidatePath(queryClient, getListAllNetworksQueryKey()[0]);
			void queryClient.invalidateQueries({
				queryKey: getListNetworksQueryKey(project),
			});
			announceSaved(project, name);
			const all = unique(
				written.warnings,
				(warning) => `${warning.location}/${warning.message}`,
			);
			const warned = all.slice(0, SHOWN_WARNINGS);
			const more = all.length - warned.length;
			// Not awaited: a solve after the save must not wait on a read made only for the
			// toast's number.
			const announced = queryClient
				.fetchQuery(
					getGetNetworkVersionQueryOptions(project, name, written.version_id),
				)
				.then(
					(version) => version.version_number,
					() => undefined,
				)
				.then((number) => {
					setWrittenNumber(number);
					toast.add({
						title:
							number === undefined
								? t`Saved a new version`
								: t`Saved v${i18n.number(number)}`,
						description:
							warned.length === 0 ? (
								batch.title
							) : (
								<>
									<span className="block">{batch.title}</span>
									{warned.map((warning) => (
										<span
											key={`${warning.location}/${warning.message}`}
											className="block"
										>
											{`${warning.location}: ${warning.message}`}
										</span>
									))}
									{more > 0 && (
										<span className="block">
											{t`and ${i18n.number(more)} more`}
										</span>
									)}
								</>
							),
						type: warned.length === 0 ? "success" : "warning",
					});
				});
			saved.current = { version: written.version_id, saved: true, announced };
			// After the number's read has begun, which a read of the network's current
			// version would otherwise cancel. Components stays read-only until its rows are
			// read at this version.
			queryClient.setQueryData<Network>(
				getGetNetworkQueryKey(project, name),
				(was) =>
					was && {
						...was,
						version_id: written.version_id,
						// The list the version holds, so no constraint of the last one is edited
						// against it while the network is read again.
						...(batch.constraints !== undefined && {
							constraints: batch.constraints,
						}),
					},
			);
			return saved.current;
		} catch (error) {
			if (isStale(error)) return refusedStale(parts);
			// The series route can refuse a series for a component that a newer version no
			// longer holds, rather than answer the If-Match as stale.
			if (
				write?.route === "series" &&
				problemOf(error)?.type === "/problems/invalid-uploaded-series"
			) {
				const moved = await movedOn();
				if (moved === undefined) {
					trackSaveRefused(["series"], refusalReason(problemOf(error)?.type));
					return unchecked();
				}
				if (moved) return refusedStale(parts);
			}
			refuse(error, sources, sent, sentSeries, parts, sentConstraints);
			return undefined;
		} finally {
			settle();
		}
	};

	const send = async (
		write: Write,
		base: string,
	): Promise<{
		version_id: string;
		created: boolean;
		warnings: readonly WriteWarning[];
		changed?: readonly unknown[];
	}> => {
		const headers = { "If-Match": `"${base}"` };
		const { batch, series } = write;
		if (write.route === "series") {
			const written = await updateNetworkSeries(
				project,
				name,
				write.series,
				{ title: batch.title, description: batch.description },
				{ headers },
			);
			return { ...written, warnings: [] };
		}
		const written =
			series === undefined
				? await editComponentsWithJson(project, name, batch, { headers })
				: await editComponentsWithFormData(
						project,
						name,
						{ batch, series },
						{ headers },
					);
		return { ...written, created: true };
	};

	const goTo = (refusal: BatchRefusal) => {
		useSaveVersion.getState().goTo({
			project,
			name,
			type: refusal.entry.type,
			key: refusal.entry.name,
			field: refusal.field ?? "name",
		});
		void navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project, name, type: refusal.entry.type },
		});
	};

	const unchangedSinceRefusal =
		outcome?.kind === "refused" &&
		outcome.draft === draft &&
		outcome.series === series &&
		outcome.constraints === constraints;
	const invalid = invalidCellProblems(record, network.data?.timesteps ?? []);
	const blank = title.trim() === "";
	const untitled = blank && record !== undefined && landed === undefined;
	const cannotSave =
		busy ||
		(landed === undefined &&
			(stale ||
				blank ||
				unchangedSinceRefusal ||
				record === undefined ||
				typesReading ||
				undescribed.length > 0 ||
				networkUnread ||
				unread.length > 0 ||
				typeListUnread ||
				empty.length > 0 ||
				gone.length > 0 ||
				invalid.length > 0));
	const next = current.data?.version_number;

	const fields = (
		<>
			{outcome?.kind === "failed" && (
				<p
					role="alert"
					className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{outcome.messages.map((message) => (
						<span key={message} className="block">
							{message}
						</span>
					))}
				</p>
			)}
			<FloatingField
				htmlFor="version-title"
				label={t`Title`}
				invalid={untitled || titleProblem !== undefined}
				below={
					(untitled || titleProblem !== undefined) && (
						<FieldError id="version-title-error" className="text-xs">
							{titleProblem ?? t`A version needs a title.`}
						</FieldError>
					)
				}
			>
				<form.Field name="title">
					{(field) => (
						<Input
							id="version-title"
							className="h-11.5 rounded-lg px-3 text-sm"
							value={title}
							disabled={busy || landed !== undefined}
							aria-invalid={untitled || titleProblem !== undefined}
							aria-describedby={
								untitled || titleProblem !== undefined
									? "version-title-error"
									: undefined
							}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setTitleProblem(undefined);
								field.handleChange(event.target.value);
							}}
						/>
					)}
				</form.Field>
			</FloatingField>
			<div className="flex min-h-11.5 items-center rounded-lg border border-border-strong px-3.5">
				<span className="font-semibold text-foreground">
					{plural(count, { one: "# change", other: "# changes" })}
				</span>
			</div>
			{landed === undefined &&
				(addedUndescribed.length > 0 || networkUnread) && (
					<div className="flex items-center gap-3">
						<p role="alert" className="flex-1 text-destructive text-sm">
							{t`The fields of the components the draft adds could not be read.`}
						</p>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => {
								if (networkUnread) void network.refetch();
								for (const type of addedUndescribed)
									void queryClient.refetchQueries({
										queryKey: componentTypeQueryOptions(framework, type)
											.queryKey,
									});
							}}
						>
							{t`Try again`}
						</Button>
					</div>
				)}
			{landed === undefined &&
				(unread.length > 0 ||
					typeListUnread ||
					changedUndescribed.length > 0) && (
					<div className="flex items-center gap-3">
						<p role="alert" className="flex-1 text-destructive text-sm">
							{t`The components the draft changes could not be read.`}
						</p>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => {
								if (typeListUnread) void types.refetch();
								for (const type of changedUndescribed)
									void queryClient.refetchQueries({
										queryKey: componentTypeQueryOptions(framework, type)
											.queryKey,
									});
								for (const type of unread)
									void queryClient.refetchQueries({
										queryKey: getListComponentsQueryOptions(
											project,
											name,
											type,
											{
												version: draft?.baseVersion ?? "",
											},
										).queryKey,
									});
							}}
						>
							{t`Try again`}
						</Button>
					</div>
				)}
			{landed === undefined && empty.length > 0 && (
				<div className="flex flex-col gap-2">
					<p className="text-destructive text-sm">
						{t`Fill in the required fields to save.`}
					</p>
					<CellList
						label={t`Required fields left empty`}
						cells={empty}
						withField={false}
						busy={busy}
						onGoTo={goTo}
					/>
				</div>
			)}
			{landed === undefined && gone.length > 0 && (
				<div className="flex flex-col gap-2">
					<p className="text-destructive text-sm">
						{t`Point these at a component your draft keeps to save.`}
					</p>
					<CellList
						label={t`References to deleted components`}
						cells={gone}
						withField={false}
						busy={busy}
						onGoTo={goTo}
					/>
				</div>
			)}
			{landed === undefined && invalid.length > 0 && (
				<div className="flex flex-col gap-2">
					<p className="text-destructive text-sm">
						{t`Fix the series cells that are not numbers to save.`}
					</p>
					<ul className="flex flex-col gap-1 text-sm">
						{invalid.map(({ key, message }) => (
							<li key={key}>{message}</li>
						))}
					</ul>
				</div>
			)}
			{outcome?.kind === "refused" && (
				<div className="flex flex-col gap-2">
					<p role="alert" className="text-destructive text-sm">
						{outcome.form?.map((message) => (
							<span key={message} className="block">
								{message}
							</span>
						)) ?? t`Nothing was saved. Your draft is kept.`}
					</p>
					<CellList
						label={t`Refused changes`}
						cells={outcome.refusals}
						busy={busy}
						onGoTo={goTo}
					/>
				</div>
			)}
			{describing ? (
				<div className="grid gap-1.5">
					<Label htmlFor="version-description">{t`Description`}</Label>
					<form.Field name="description">
						{(field) => (
							<Textarea
								id="version-description"
								autoFocus
								rows={3}
								value={field.state.value}
								disabled={busy || landed !== undefined}
								placeholder={t`What changed and why`}
								onBlur={field.handleBlur}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						)}
					</form.Field>
				</div>
			) : (
				<button
					type="button"
					className="-mt-1 flex w-fit items-center gap-1.5 text-sm text-foreground-secondary transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-60"
					disabled={busy || landed !== undefined}
					onClick={() => setDescribing(true)}
				>
					<PlusIcon className="size-3.5" />
					{t`Add description`}
				</button>
			)}
		</>
	);

	if (solve) {
		const saving = next === undefined ? undefined : i18n.number(next + 1);
		// Once the save has settled, a retry solves only what it left.
		const solved = landed?.saved === false ? next : writtenNumber;
		const solving = solved === undefined ? undefined : i18n.number(solved);
		return (
			<SolveForm
				project={project}
				name={name}
				post={post.current}
				onDone={onDone}
				chosen={chosen}
				saveFirst={{
					heading: t`Save and solve`,
					description:
						chosen === undefined
							? undefined
							: landed !== undefined
								? solving === undefined
									? undefined
									: t`Solves v${solving}.`
								: saving === undefined
									? undefined
									: plural(count, {
											one: `Saves your change as v${saving}, then solves v${saving}.`,
											other: `Saves your changes as v${saving}, then solves v${saving}.`,
										}),
					fields,
					disabled: cannotSave,
					busy,
					save: () => save(true),
					onSubmittingChange: onSolvingChange,
					onSolved: () => {
						onDone();
						void navigate({
							to: "/projects/$project/networks/$name/solve",
							params: { project, name },
						});
					},
					onSaveOnly: () =>
						void save().then((version) => {
							if (version !== undefined) onDone();
						}),
				}}
			/>
		);
	}

	return (
		<form
			noValidate
			className="grid gap-5"
			onSubmit={(event) => {
				event.preventDefault();
				if (cannotSave) return;
				void save().then((result) => {
					if (result !== undefined) onDone();
				});
			}}
		>
			<DialogHeader>
				<DialogTitle>{t`Save a new version`}</DialogTitle>
			</DialogHeader>
			{fields}
			<DialogFooter>
				<Button
					type="button"
					variant="outline"
					size="lg"
					disabled={busy}
					onClick={onDone}
				>
					{t`Keep editing`}
				</Button>
				<Button type="submit" size="lg" disabled={cannotSave}>
					{next === undefined
						? t`Save version`
						: t`Save v${i18n.number(next + 1)}`}
				</Button>
			</DialogFooter>
		</form>
	);
}

function CellList({
	label,
	cells,
	withField = true,
	busy,
	onGoTo,
}: {
	label: string;
	cells: readonly BatchRefusal[];
	withField?: boolean;
	busy: boolean;
	onGoTo: (refusal: BatchRefusal) => void;
}) {
	const { t } = useLingui();
	return (
		<ScrollArea className="max-h-60 min-h-0 rounded-xl border">
			<ul aria-label={label} className="divide-y">
				{unique(cells, refusalKey).map((refusal) => (
					<li
						key={refusalKey(refusal)}
						className="flex items-center gap-3 px-3 py-2"
					>
						<span className="w-23 shrink-0 truncate text-muted-foreground text-xs">
							{typeSingularLabel(refusal.entry.type) ??
								typeLabel(refusal.entry.type)}
						</span>
						<span className="min-w-0 flex-1">
							<span className="block truncate text-foreground text-sm">
								{refusal.shownName ?? refusal.entry.name}
							</span>
							<span className="block text-destructive text-xs">
								{refusal.field === undefined || !withField
									? refusal.message
									: `${refusal.field}: ${refusal.message}`}
							</span>
						</span>
						<Button
							type="button"
							variant="link"
							size="sm"
							disabled={busy}
							onClick={() => onGoTo(refusal)}
						>
							{t`Go to cell`}
						</Button>
					</li>
				))}
			</ul>
		</ScrollArea>
	);
}
