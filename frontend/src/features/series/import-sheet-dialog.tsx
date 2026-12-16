import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import type {
	ExtendedFloat,
	FieldDescription,
} from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetNetworkQueryKey,
	getListAllNetworksQueryKey,
	getListNetworksQueryKey,
	updateNetworkSeries,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	componentSeriesQueryOptions,
	type TypeSeries,
} from "@/features/components/utils";
import {
	announceSaved,
	holdHandover,
	writeRefusal,
	writesNetwork,
} from "@/features/drafts/draft-lock";
import { seriesPart } from "@/features/drafts/record";
import {
	axisFingerprint,
	type SeriesAddress,
	type SeriesDraft,
} from "@/features/drafts/series-draft";
import {
	draftKey,
	dropPendingEdit,
	readDraftRecord,
	updateSeriesAt,
} from "@/features/drafts/store";
import { trackSheetImportSaved } from "@/features/drafts/track-save";
import { useSaveVersion } from "@/features/drafts/use-save-version";
import { useVersionNumber } from "@/features/drafts/use-version-number";
import { singular } from "@/features/drafts/utils";
import { RefusalNotice } from "@/features/networks/refusal-notice";
import {
	type DialogRefusal,
	refusalOf,
	typeNoun,
	typeNounOne,
} from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { useWindowDropHandler } from "@/features/shell/use-window-drop-handler";
import type { CsvRead, CsvTable } from "@/lib/csv";
import { own } from "@/lib/own";
import { invalidatePath } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import {
	CircleAlertIcon,
	FileIcon,
	FileUpIcon,
	TriangleAlertIcon,
} from "@/ui/icons";
import { toast } from "@/ui/toast";
import { MAX_BYTES } from "./constants";
import {
	type Between,
	blankColumns,
	type Finer,
	fitSummary,
	fitTable,
	readAxis,
	readSeriesTable,
	tableHeaders,
	timeColumnOf,
	type YearMatch,
} from "./fit";
import { FitSection } from "./fit-section";
import {
	editedCells,
	editsOf,
	holdsEdits,
	IMPORT_CAP,
	importedToast,
	listed,
	matchByName,
	movesAny,
	NOT_IMPORTED,
	splitHeading,
	versionText,
	withoutSeries,
} from "./import-sheet";
import {
	ImportSheetColumns,
	ImportSheetColumnsTime,
	type ImportSheetRow,
} from "./import-sheet-columns";
import { ImportSheetGuard } from "./import-sheet-guard";
import { pastedFile } from "./pasted-file";
import { useFileOverWindow } from "./use-file-over-window";
import { usePastedText } from "./use-pasted-text";

export interface ImportSheetDialogProps {
	project: string;
	network: string;
	type: string;
	componentType: string;
	field: FieldDescription;
	// The saved components, by the names the version holds.
	components: readonly string[];
	// Components the draft creates: a column naming one is not imported, as nothing
	// saved holds it to write to.
	created: readonly string[];
	// By attribute, each component holding a series at `version`, with its length.
	heldBy: TypeSeries;
	// The draft's series part, where it holds on `version`'s axis.
	part: SeriesDraft | undefined;
	// Whether the components, the series index and the axis are all read at `version`.
	ready: boolean;
	// The network's current version, as the page knows it; undefined until read.
	current: string | undefined;
	// The version the components were read at, which the write must still find current.
	version: string;
	timesteps: readonly string[];
	// A file already in hand, from a drop or a paste on the page.
	file?: File;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

const NO_HELD: Readonly<Record<string, number>> = {};

interface SheetValues {
	file: File | undefined;
	table: CsvRead | undefined;
	time: number;
	// File column -> the component it goes to, or NOT_IMPORTED.
	targets: Record<number, string>;
	years: YearMatch;
	between: Between;
	finer: Finer;
}

const defaultValues: SheetValues = {
	file: undefined,
	table: undefined,
	time: 0,
	targets: {},
	years: "calendar",
	between: "line",
	finer: "mean",
};

function sameSheet(a: SheetValues, b: SheetValues) {
	const columns = Object.keys(a.targets).map(Number);
	return (
		a.file === b.file &&
		a.table === b.table &&
		a.time === b.time &&
		a.years === b.years &&
		a.between === b.between &&
		a.finer === b.finer &&
		columns.length === Object.keys(b.targets).length &&
		columns.every((column) => a.targets[column] === b.targets[column])
	);
}

interface Plan {
	// The version the mapping and the fit were reviewed on.
	base: string;
	type: string;
	attribute: string;
	patch: Record<string, ExtendedFloat[]>;
	title: string;
	description: string;
	replaced: readonly SeriesAddress[];
	// Every series the import writes, with the draft's edits to each as the plan saw them.
	targets: readonly SeriesAddress[];
	confirmed: readonly string[];
	// The draft's cells over the replaced series, as the guard shows them.
	cells: number;
}

export function ImportSheetDialog({
	open,
	onOpenChange,
	...props
}: ImportSheetDialogProps) {
	const [busy, setBusy] = useState(false);
	// The attribute the dialog opened on: the page may move to another while it is open.
	const [pinned, setPinned] = useState<FieldDescription>();
	if (open && pinned === undefined) setPinned(props.field);
	if (!open && pinned !== undefined) setPinned(undefined);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !busy) onOpenChange(next);
			}}
		>
			<DialogContent className="sm:max-w-195" showCloseButton={!busy}>
				{open && (
					<ImportSheet
						{...props}
						field={pinned ?? props.field}
						onBusyChange={setBusy}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function ImportSheet({
	project,
	network,
	type,
	componentType,
	field: { name: attribute, unit },
	components,
	created,
	heldBy,
	part,
	ready: settled,
	current,
	version,
	timesteps,
	file: initial,
	onBusyChange,
	onDone,
}: Omit<ImportSheetDialogProps, "open" | "onOpenChange"> & {
	onBusyChange: (busy: boolean) => void;
	onDone: () => void;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const held = useMemo(
		() => own(heldBy, attribute) ?? NO_HELD,
		[heldBy, attribute],
	);
	const input = useRef<HTMLInputElement>(null);
	const scope = useRef<HTMLDivElement>(null);
	const over = useFileOverWindow();
	const axis = useMemo(() => readAxis(timesteps), [timesteps]);
	const number = useVersionNumber(project, network, version);
	const one = typeNounOne(type) ?? singular(componentType);
	const many = typeNoun(type);
	const [sending, setSending] = useState(false);
	const [refusal, setRefusal] = useState<DialogRefusal>();
	const [guarding, setGuarding] = useState(false);
	// The plan the guard asked about, with the edits it showed.
	const [guarded, setGuarded] = useState<Plan>();
	const [discardRefused, setDiscardRefused] = useState<string>();
	// Why the last Import ended without writing, where nothing else says so.
	const [notice, setNotice] = useState<string>();
	// A file arriving while the import is under way or awaits an answer would change
	// what Import was asked to write.
	const blocked = useRef(false);
	// The version the mapping and the fit were reviewed on.
	const reviewed = useRef(version);
	const sendingNow = useRef(false);

	const form = useForm({ defaultValues });

	const fileProblem = (file: File | undefined) => {
		if (file === undefined) return undefined;
		if (!file.name.toLowerCase().endsWith(".csv"))
			return t`Choose a .csv file.`;
		return file.size > MAX_BYTES
			? t`The file is over 50 MB, the most an import takes.`
			: undefined;
	};

	const matchColumns = useCallback(
		(table: CsvTable, time: number): Record<number, string> => {
			const headers = tableHeaders(table, axis);
			const blank = blankColumns(table, axis);
			const indexes = Array.from(
				{ length: table.columns },
				(_, index) => index,
			).filter((index) => index !== time);
			// A heading that exactly names a component the draft creates is left out
			// before any saved name is tried loosely against it.
			const creates = new Set(created);
			const found = matchByName(
				indexes.map((index) => {
					const name = headers?.[index]
						? splitHeading(headers[index]).name
						: undefined;
					return name === undefined || creates.has(name) ? undefined : name;
				}),
				components,
			);
			return Object.fromEntries(
				indexes.map((index, at) => [
					index,
					blank.has(index) ? NOT_IMPORTED : (found[at] ?? NOT_IMPORTED),
				]),
			);
		},
		[axis, components, created],
	);

	// Stable, so a column row redraws only when its own props change.
	const setTarget = useCallback(
		(column: number, target: string) =>
			form.setFieldValue("targets", (current) => ({
				...current,
				[column]: target,
			})),
		[form],
	);

	const load = (file: File | undefined) => {
		if (file === undefined || blocked.current) return;
		// Only a refresh to the current version clears a stale refusal.
		setRefusal((shown) => (shown?.stale ? shown : undefined));
		setNotice(undefined);
		form.setFieldValue("table", undefined);
		form.setFieldValue("file", file);
		if (fileProblem(file) !== undefined) return;
		void file.text().then(
			(text) => {
				if (form.getFieldValue("file") !== file) return;
				// Read against the axis and components of the version shown when it lands.
				const { axis: now, matchColumns: match } = parsing.current;
				const table = readSeriesTable(text, now);
				const time = "rows" in table ? timeColumnOf(table, now) : 0;
				form.setFieldValue("time", time);
				form.setFieldValue(
					"targets",
					"rows" in table ? match(table, time) : {},
				);
				form.setFieldValue("table", table);
			},
			() => {
				if (form.getFieldValue("file") === file)
					form.setFieldValue("table", {
						problem: t`The file could not be read.`,
					});
			},
		);
	};
	const parsing = useRef({ axis, matchColumns });
	useLayoutEffect(() => {
		parsing.current = { axis, matchColumns };
	});
	const latestLoad = useRef(load);
	useEffect(() => {
		latestLoad.current = load;
	});
	const started = useRef<File>(undefined);
	useEffect(() => {
		if (initial === undefined || started.current === initial) return;
		started.current = initial;
		latestLoad.current(initial);
	}, [initial]);

	const [dropRefused, setDropRefused] = useState(false);
	useWindowDropHandler({
		label: undefined,
		accept: [".csv"],
		modal: true,
		onDrop: (drop) => {
			const [only] = drop.files;
			const several =
				drop.files.length !== 1 ||
				drop.entries.some((entry) => entry.isDirectory);
			setDropRefused(several);
			if (!several) latestLoad.current(only);
		},
	});
	usePastedText(scope, (text) => latestLoad.current(pastedFile(text)));

	const sheet = useStore(form.store, (state) => state.values);
	const { file, table, time, targets, years, between, finer } = sheet;
	const parsed = table !== undefined && "rows" in table ? table : undefined;
	const headers = useMemo(
		() => (parsed === undefined ? undefined : tableHeaders(parsed, axis)),
		[parsed, axis],
	);
	const columnNames = useMemo(
		() =>
			parsed === undefined
				? []
				: Array.from({ length: parsed.columns }, (_, index) => {
						const shown = i18n.number(index + 1);
						return headers?.[index] || t`Column ${shown}`;
					}),
		[parsed, headers, i18n, t],
	);
	const columns = useMemo(
		() => columnNames.flatMap((_, index) => (index === time ? [] : [index])),
		[columnNames, time],
	);
	const auto = useMemo(
		() => (parsed === undefined ? {} : matchColumns(parsed, time)),
		[parsed, time, matchColumns],
	);
	const blank = useMemo(
		() =>
			parsed === undefined ? new Set<number>() : blankColumns(parsed, axis),
		[parsed, axis],
	);
	const mappedKey = columns
		.filter((index) => (targets[index] ?? NOT_IMPORTED) !== NOT_IMPORTED)
		.join(",");
	const mapped = useMemo(
		() => (mappedKey === "" ? [] : mappedKey.split(",").map(Number)),
		[mappedKey],
	);
	const values = mapped.length * axis.labels.length;
	const overCap = values > IMPORT_CAP;
	const fit = useMemo(
		() =>
			parsed === undefined || overCap || mapped.length === 0
				? undefined
				: fitTable(parsed, { time, values: mapped }, axis, {
						years,
						between,
						finer,
					}),
		[parsed, time, mapped, axis, years, between, finer, overCap],
	);
	const fitted = fit !== undefined && "columns" in fit ? fit : undefined;
	// By file column: the fit's columns are in the order of `mapped`.
	const fittedAt = useMemo(
		() =>
			new Map(
				fitted === undefined
					? []
					: mapped.map((index, at) => [index, fitted.columns[at]]),
			),
		[fitted, mapped],
	);

	const rows = useMemo(() => {
		const result = new Map<number, ImportSheetRow>();
		const taken = new Map<string, number>();
		for (const index of columns) {
			const target = targets[index] ?? NOT_IMPORTED;
			if (target === NOT_IMPORTED) {
				const header = headers?.[index];
				result.set(index, {
					kind: "skipped",
					unmatched: auto[index] === NOT_IMPORTED,
					blank: blank.has(index),
					created:
						auto[index] === NOT_IMPORTED && header
							? matchByName([splitHeading(header).name], created)[0]
							: undefined,
				});
				continue;
			}
			const earlier = taken.get(target);
			if (earlier !== undefined) {
				const first = columnNames[earlier] ?? "";
				result.set(index, {
					kind: "refused",
					problem: t`${first} goes to ${target} too. Each ${one} takes one column.`,
				});
				continue;
			}
			taken.set(target, index);
			const read = fittedAt.get(index);
			if (read === undefined) continue;
			if ("problem" in read) {
				result.set(index, { kind: "refused", problem: read.problem });
				continue;
			}
			const header = headers?.[index]
				? splitHeading(headers[index])
				: undefined;
			const headed = header?.unit;
			result.set(index, {
				kind: "ready",
				replaces: Object.hasOwn(held, target),
				column: read,
				warning:
					headed !== undefined && headed !== unit
						? unit === null
							? t`Headed ${headed}; ${attribute} is unitless.`
							: t`Headed ${headed}; ${attribute} is in ${unit}.`
						: undefined,
			});
		}
		return result;
	}, [
		columns,
		targets,
		auto,
		blank,
		columnNames,
		one,
		fittedAt,
		headers,
		created,
		held,
		unit,
		attribute,
		t,
	]);

	const ready = [...rows.entries()].flatMap(([index, row]) =>
		row.kind === "ready" ? [{ index, row }] : [],
	);
	const refused = [...rows.values()].some(({ kind }) => kind === "refused");
	const replaced = ready.filter(({ row }) => row.replaces).length;
	const added = ready.length - replaced;
	const skipped = columns.length - mapped.length;
	const matched = new Set(
		mapped
			.filter((index) => rows.get(index)?.kind !== "refused")
			.map((index) => targets[index]),
	).size;
	const reached = new Set(
		Object.values(targets).filter((target) => target !== NOT_IMPORTED),
	);
	const emptied = new Set(
		matchByName(
			[...blank].map((index) =>
				headers?.[index] ? splitHeading(headers[index]).name : undefined,
			),
			components,
		),
	);
	const unreached = components.filter(
		(name) => !reached.has(name) && !emptied.has(name),
	);

	const writes = ready.map(({ index }) => targets[index] ?? NOT_IMPORTED);
	const edited = writes.filter((component) =>
		holdsEdits(part, { type, attribute, component }),
	);

	const fileText =
		fileProblem(file) ??
		(table !== undefined && "problem" in table
			? table.problem
			: parsed !== undefined && parsed.columns < 2
				? t`The file needs a time column and a value column.`
				: undefined);
	const timeText =
		fit !== undefined && "problem" in fit ? fit.problem : undefined;
	const canWrite =
		fitted !== undefined &&
		timeText === undefined &&
		!refused &&
		ready.length > 0;

	const plan = (): Plan | undefined => {
		if (!canWrite || file === undefined) return undefined;
		// Built whole: an assignment to a component named `__proto__` sets the prototype.
		const patch: Record<string, ExtendedFloat[]> = Object.fromEntries(
			ready.flatMap(({ index, row }) => {
				const target = targets[index];
				return target === undefined ? [] : [[target, row.column.values]];
			}),
		);
		const count = Object.keys(patch).length;
		const replaced = edited.map((component) => ({
			type,
			attribute,
			component,
		}));
		const targetsOf = Object.keys(patch).map((component) => ({
			type,
			attribute,
			component,
		}));
		return {
			base: reviewed.current,
			type,
			attribute,
			patch,
			title: plural(count, {
				one: `Import ${attribute} for # ${one}`,
				other: `Import ${attribute} for # ${many}`,
			}),
			description: versionText(file, fitted),
			replaced,
			targets: targetsOf,
			confirmed: targetsOf.map((at) => editsOf(part, at)),
			cells: replaced.reduce((sum, at) => sum + editedCells(part, at), 0),
		};
	};

	// `discarded`: the guard's Discard took the draft's edits out before this send.
	const send = async (sent: Plan, at: string, discarded = false) => {
		setSending(true);
		setRefusal(undefined);
		setNotice(undefined);
		// The columns already matched again on a newer version answer a stale refusal of
		// `at`; refused, they would stay blocked though nothing moved since.
		const refuseStale = () => {
			const answered = reviewed.current !== at;
			if (!answered) setRefusal({ stale: true });
			if (discarded) setNotice(discardedMoved);
			else if (answered) setNotice(moved);
		};
		try {
			const written = await holdHandover(
				project,
				network,
				async () => {
					if (!writesNetwork(project, network)) return undefined;
					const landed = await updateNetworkSeries(
						project,
						network,
						{ [sent.type]: { [sent.attribute]: sent.patch } },
						{ title: sent.title, description: sent.description },
						{ headers: { "If-Match": `"${at}"` } },
					);
					if (landed.created) announceSaved(project, network);
					return landed;
				},
				false,
			);
			if (written === undefined) {
				setRefusal({
					stale: false,
					detail: writeRefusal(project, network),
				});
				return;
			}
			// A write that changes nothing skips the If-Match check, so it can answer a
			// newer version, which the mapping was not reviewed on.
			if (!written.created && written.version_id !== at) {
				refuseStale();
				void invalidatePath(
					queryClient,
					getGetNetworkQueryKey(project, network)[0],
				);
				return;
			}
			if (written.created) {
				trackSheetImportSaved(written.changed);
				const cells = written.changed.reduce(
					(sum, { type, attribute, component }) =>
						type === sent.type &&
						attribute === sent.attribute &&
						Object.hasOwn(sent.patch, component)
							? sum + (sent.patch[component]?.length ?? 0)
							: sum,
					0,
				);
				if (cells > 0)
					track("series_edited", {
						via: "import_sheet",
						component_type: sent.type,
						attribute: sent.attribute,
						cells,
					});
			}
			// New or replaced as the version written over held them.
			const heldAt =
				at === version
					? held
					: await queryClient
							.fetchQuery(componentSeriesQueryOptions(project, network, at))
							.then(
								(index) => index.series[sent.type]?.[sent.attribute] ?? {},
								() => held,
							);
			toast.add(importedToast(sent.attribute, written, heldAt));
			void invalidatePath(
				queryClient,
				getGetNetworkQueryKey(project, network)[0],
			);
			void invalidatePath(queryClient, getListAllNetworksQueryKey()[0]);
			void queryClient.invalidateQueries({
				queryKey: getListNetworksQueryKey(project),
			});
			onDone();
		} catch (error) {
			const refused = refusalOf(error, t`Could not import the series.`);
			if (refused.stale) refuseStale();
			else {
				setRefusal(refused);
				if (discarded)
					setNotice(
						t`The edits were discarded, but the import was not written.`,
					);
			}
		} finally {
			setSending(false);
		}
	};

	const importSheet = () => {
		if (retry !== undefined && lagging) {
			if (!unchanged || blocked.current || refusal?.stale) return;
			const { plan: sent } = retry;
			// `part` is of the version the page shows, not of the one the save wrote.
			const now = seriesPart(readDraftRecord(project, network));
			if (
				now?.baseVersion === sent.base &&
				sent.targets.some((at) => holdsEdits(now, at))
			)
				setAsking({ base: sent.base, sheet });
			else void send(sent, sent.base);
			return;
		}
		const sent = plan();
		if (sent === undefined || blocked.current || refusal?.stale) return;
		setNotice(undefined);
		if (sent.replaced.length > 0) {
			setDiscardRefused(undefined);
			asked.current += 1;
			setGuarded(sent);
			setGuarding(true);
			return;
		}
		void send(sent, sent.base);
	};

	const moved = t`The network moved to another version. Check the columns, then import again.`;
	const changedEdits = t`Another tab changed these edits, so they were not discarded. Check them and try again.`;
	const latestPlan = useRef(plan);
	useLayoutEffect(() => {
		latestPlan.current = plan;
	});
	// Whether the page's version, and the network's as far as the page knows it, are
	// still the one the mapping was reviewed on.
	const live = useRef({ version, current });
	useLayoutEffect(() => {
		live.current = { version, current };
	});
	const agrees = (base = reviewed.current) =>
		live.current.version === base &&
		(live.current.current === undefined || live.current.current === base);
	const discardedMoved = t`The edits were discarded, but the network moved to another version. Check the columns, then import again.`;
	// After a refusal, the guard asks again about the draft as it now stands; with nothing
	// left to replace, it closes and says why nothing was written.
	const askAgain = () => {
		const next = latestPlan.current();
		if (next === undefined) {
			closeGuard();
			setNotice(changedEdits);
			return;
		}
		if (next.replaced.length > 0) {
			setGuarded(next);
			return;
		}
		// The draft may still be settling: Import asks again with what it then holds.
		closeGuard();
		setNotice(changedEdits);
	};
	// Only the guard that asked sends: a Discard the draft settles after the guard closed,
	// or after another was asked, writes nothing.
	const asked = useRef(0);
	const closeGuard = () => {
		asked.current += 1;
		setGuarding(false);
	};
	useEffect(
		() => () => {
			asked.current += 1;
		},
		[],
	);
	const discardEdits = () => {
		const sent = guarded;
		if (sent === undefined) return;
		// A draft another tab saved or cleared leaves nothing the guard showed.
		if (part === undefined) {
			askAgain();
			return;
		}
		if (!agrees(sent.base)) {
			closeGuard();
			setNotice(moved);
			return;
		}
		// Edits that changed since the guard asked are shown again, not discarded unseen.
		if (
			sent.targets.some(
				(at, index) => editsOf(part, at) !== sent.confirmed[index],
			)
		) {
			setDiscardRefused(changedEdits);
			askAgain();
			return;
		}
		asked.current += 1;
		const ticket = asked.current;
		setSending(true);
		let operation: number | undefined;
		operation = updateSeriesAt(
			project,
			network,
			part.baseVersion,
			// Only the replaced series: a target the draft deletes would refuse the write.
			sent.replaced,
			(series, ats) => withoutSeries(series, ats),
			(outcome, reason) => {
				if (outcome !== "stored") {
					// A refused write stays queued for the next one; this one must not land.
					dropPendingEdit(project, network, operation);
					if (ticket !== asked.current) return;
					setSending(false);
					setDiscardRefused(
						reason === "version"
							? t`The draft moved to another version, so the change was not made.`
							: reason === "axis"
								? t`The draft's timesteps changed, so the change was not made.`
								: reason === "gone"
									? t`A component the change wrote to has gone from the draft, so it was not made.`
									: reason === "series"
										? changedEdits
										: t`The edits were not discarded. Try again once the draft is up to date.`,
					);
					if (reason === "series") askAgain();
					return;
				}
				if (ticket !== asked.current) return;
				setGuarding(false);
				if (!agrees(sent.base)) {
					setSending(false);
					setNotice(discardedMoved);
					return;
				}
				void send(sent, sent.base, true);
			},
			{
				axis: axisFingerprint(timesteps),
				reports: true,
				// Discards only the edits the guard showed, and refuses if any target changed.
				refuse: (series) =>
					sent.targets.some(
						(at, index) => editsOf(series, at) !== sent.confirmed[index],
					),
			},
		);
	};

	// Save draft… opens the one Save version, which may take several tries; the import
	// follows on the version a save wrote, or on the current one where the save found
	// nothing to write. Closing it unsaved imports nothing.
	const key = draftKey(project, network);
	const [awaiting, setAwaiting] = useState<{ before: unknown; plan: Plan }>();
	// The import a save was followed by, on the version it wrote, while the page may
	// still show the version the save was made from (`from`): only that plan, unchanged,
	// can be sent before the page reads the saved one.
	const [retry, setRetry] = useState<{
		plan: Plan;
		from: string;
		sheet: SheetValues;
	}>();
	const lagging = retry !== undefined && version !== retry.plan.base;
	const unchanged = retry !== undefined && sameSheet(sheet, retry.sheet);
	// A retry over edits the draft holds on the saved version, asked again through the
	// guard once the page reads that version.
	const [asking, setAsking] = useState<{ base: string; sheet: SheetValues }>();
	const latestImport = useRef(importSheet);
	useLayoutEffect(() => {
		latestImport.current = importSheet;
	});
	useEffect(() => {
		if (asking === undefined || retry !== undefined || !settled) return;
		setAsking(undefined);
		if (version === asking.base && sameSheet(form.state.values, asking.sheet))
			latestImport.current();
	}, [asking, retry, settled, version, form]);
	const wrote = useSaveVersion((state) => state.wrote[key]);
	const saveOpen = useSaveVersion((state) => state.network !== null);
	const latest = useRef(send);
	useEffect(() => {
		latest.current = send;
	});
	useEffect(() => {
		if (awaiting === undefined) return;
		if (wrote !== awaiting.before) {
			const at = wrote?.version ?? wrote?.kept;
			// A failed save may be tried again while Save version stays open.
			if (at === undefined || at === null) {
				setAwaiting({ ...awaiting, before: wrote });
				return;
			}
			setAwaiting(undefined);
			const { plan: sent } = awaiting;
			// The values are by position on the version the fit was reviewed on.
			const savedOn = wrote?.sent?.baseVersion ?? wrote?.kept;
			if (savedOn !== sent.base) {
				setNotice(moved);
				return;
			}
			if (movesAny(wrote?.sent, sent.type, Object.keys(sent.patch))) {
				setNotice(
					t`The save renamed or removed components this import writes to. Check the columns, then import again.`,
				);
				return;
			}
			// Reviewed on the version the save wrote, so the page reading it again keeps
			// the import's own outcome.
			reviewed.current = at;
			const paired = { ...sent, base: at };
			setRetry({ plan: paired, from: sent.base, sheet: form.state.values });
			void latest.current(paired, at);
			return;
		}
		if (saveOpen) return;
		setAwaiting(undefined);
		setNotice(t`The draft was not saved, so nothing was imported.`);
	}, [wrote, saveOpen, awaiting, moved, form, t]);
	const saveDraft = () => {
		const sent = guarded;
		if (sent === undefined) return;
		if (!agrees(sent.base)) {
			closeGuard();
			setNotice(moved);
			return;
		}
		closeGuard();
		setAwaiting({ before: useSaveVersion.getState().wrote[key], plan: sent });
		useSaveVersion.getState().open({ project, name: network }, false);
	};

	const busy = sending || awaiting !== undefined;
	useLayoutEffect(() => {
		blocked.current = busy || guarding;
		sendingNow.current = sending;
	});
	useEffect(() => {
		onBusyChange(busy);
		return () => onBusyChange(false);
	}, [busy, onBusyChange]);

	// A guard asked on one version cannot act once another is known.
	const known =
		guarding &&
		!sending &&
		guarded !== undefined &&
		(version !== guarded.base ||
			(current !== undefined && current !== guarded.base));
	useEffect(() => {
		if (!known || sendingNow.current) return;
		asked.current += 1;
		setGuarding(false);
	}, [known]);

	const matchAgain = useCallback(() => {
		setRefusal(undefined);
		const table = form.getFieldValue("table");
		if (table !== undefined && "rows" in table)
			form.setFieldValue(
				"targets",
				matchColumns(table, form.getFieldValue("time")),
			);
	}, [form, matchColumns]);
	// The mapping and the fit were reviewed on `version`: on another, they are matched
	// again, and Import is asked again.
	useEffect(() => {
		if (!settled || reviewed.current === version) return;
		if (retry !== undefined && version === retry.from) return;
		reviewed.current = version;
		setRetry(undefined);
		if (!sendingNow.current) {
			asked.current += 1;
			setGuarding(false);
		}
		matchAgain();
	}, [settled, version, retry, matchAgain]);
	// A sheet changed while the page still showed the version the save was made from was
	// matched against that version's components and axis.
	useEffect(() => {
		if (retry === undefined || !settled || version !== retry.plan.base) return;
		setRetry(undefined);
		if (!sameSheet(form.state.values, retry.sheet)) matchAgain();
	}, [retry, settled, version, form, matchAgain]);
	const detail =
		parsed === undefined
			? undefined
			: t`${plural(parsed.rows.length - (headers === undefined ? 0 : 1), { one: "# row", other: "# rows" })} · ${plural(parsed.columns, { one: "# column", other: "# columns" })}`;
	const summary = [
		replaced > 0 ? t`${i18n.number(replaced)} replaced` : undefined,
		added > 0
			? plural(added, { one: "# new series", other: "# new series" })
			: undefined,
		skipped > 0
			? plural(skipped, {
					one: "# column not imported",
					other: "# columns not imported",
				})
			: undefined,
	].filter((each) => each !== undefined);
	const editedList = listed(edited);

	return (
		<div ref={scope} className="grid min-w-0 gap-4">
			<DialogHeader>
				<DialogTitle>{t`Import ${attribute}`}</DialogTitle>
			</DialogHeader>
			<input
				ref={input}
				type="file"
				accept=".csv"
				hidden
				onChange={(event) => {
					load(event.target.files?.[0]);
					event.target.value = "";
				}}
			/>
			<div className="grid gap-1.5">
				<span className="text-sm font-medium text-foreground-secondary">
					{t`File`}
				</span>
				{file !== undefined && fileText === undefined ? (
					<div
						className={cn(
							"flex items-center gap-3 rounded-lg border bg-card px-3.5 py-3",
							over && "border-2 border-brand border-dashed bg-brand/7",
						)}
					>
						<FileIcon className="size-5 shrink-0 text-muted-foreground" />
						<span className="grid min-w-0">
							<span className="truncate font-medium">{file.name}</span>
							{detail !== undefined && (
								<span className="text-xs text-foreground-secondary">
									{detail}
								</span>
							)}
						</span>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="ms-auto"
							disabled={busy}
							onClick={() => input.current?.click()}
						>
							{t`Change`}
						</Button>
					</div>
				) : (
					<div
						className={cn(
							"flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-5 py-6 text-center text-foreground-secondary",
							over
								? "border-brand bg-brand/7 text-foreground"
								: "border-border-strong",
							fileText !== undefined && "border-destructive",
						)}
					>
						<FileUpIcon className="size-6" />
						{over ? (
							<span className="font-medium">
								{t`Drop anywhere on this dialog.`}
							</span>
						) : (
							<>
								<span>{t`Drop a .csv file of up to 50 MB here, or`}</span>
								<Button
									type="button"
									variant="outline"
									onClick={() => input.current?.click()}
								>
									{t`Choose a file`}
								</Button>
								<span className="text-xs text-foreground-faint">
									{t`A file dropped anywhere on the window comes here. Rows copied from a spreadsheet paste here too.`}
								</span>
							</>
						)}
					</div>
				)}
				{dropRefused && (
					<p role="alert" className="m-0 text-sm text-destructive">
						{t`Drop one .csv file at a time.`}
					</p>
				)}
				{fileText !== undefined && (
					<p role="alert" className="m-0 text-sm text-destructive">
						{fileText}
					</p>
				)}
			</div>
			{parsed !== undefined && parsed.columns >= 2 && (
				<>
					<div className="flex flex-wrap items-end justify-between gap-3">
						<ImportSheetColumnsTime
							value={time}
							names={columnNames}
							problem={timeText}
							disabled={busy}
							onChange={(next) => {
								form.setFieldValue("time", next);
								form.setFieldValue("targets", matchColumns(parsed, next));
							}}
						/>
						<span className="text-sm text-foreground-secondary">
							{plural(columns.length, {
								one: `${i18n.number(matched)} of # column matched`,
								other: `${i18n.number(matched)} of # columns matched`,
							})}
						</span>
					</div>
					{overCap && (
						<div
							role="alert"
							className="flex items-start gap-2.5 rounded-lg border border-destructive/35 bg-destructive/5 px-3 py-2.5 text-sm"
						>
							<CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
							<div className="flex min-w-0 flex-col gap-0.5">
								<span className="font-semibold text-destructive">
									{t`Too many values`}
								</span>
								<span className="text-foreground-secondary">
									{t`This would write ${i18n.number(values)} values, over the limit of ${i18n.number(IMPORT_CAP)}. Leave some columns out.`}
								</span>
							</div>
						</div>
					)}
					<ImportSheetColumns
						columns={columns}
						names={columnNames}
						targets={targets}
						components={components}
						noun={one}
						rows={rows}
						disabled={busy}
						onTarget={setTarget}
					/>
					{fitted !== undefined && (
						<FitSection
							disabled={busy}
							fit={fitted}
							notes={fitSummary(fitted)}
							onYearsChange={(next) => form.setFieldValue("years", next)}
							onBetweenChange={(next) => form.setFieldValue("between", next)}
							onFinerChange={(next) => form.setFieldValue("finer", next)}
						/>
					)}
					{edited.length > 0 && (
						<div
							role="status"
							className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/7 px-3 py-2.5 text-sm"
						>
							<TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" />
							<div className="flex min-w-0 flex-col gap-0.5">
								<span className="font-semibold">
									{edited.length === 1
										? t`${editedList} has unsaved edits`
										: t`${editedList} have unsaved edits`}
								</span>
								<span className="text-foreground-secondary">
									{t`Importing asks first: discard them, or save the draft.`}
								</span>
							</div>
						</div>
					)}
					{unreached.length > 0 && (
						<p className="m-0 text-sm text-foreground-secondary">
							{unreached.length === 1
								? t`${listed(unreached)} gets no column and keeps what it holds.`
								: t`${listed(unreached)} get no column and keep what they hold.`}
						</p>
					)}
					{!overCap && values > 0 && (
						<p className="m-0 text-sm text-foreground-secondary">
							{plural(values, {
								one: `# value, of the ${i18n.number(IMPORT_CAP)} one import can write.`,
								other: `# values, of the ${i18n.number(IMPORT_CAP)} one import can write.`,
							})}
						</p>
					)}
				</>
			)}
			{refusal !== undefined && (
				<RefusalNotice
					name={network}
					refusal={refusal}
					busy={busy}
					onReload={() => {
						void invalidatePath(
							queryClient,
							getGetNetworkQueryKey(project, network)[0],
						);
					}}
				/>
			)}
			{notice !== undefined && (
				<p role="alert" className="m-0 text-sm text-destructive">
					{notice}
				</p>
			)}
			<DialogFooter className="items-center">
				<span className="me-auto flex flex-wrap items-center gap-2 text-sm text-foreground-secondary">
					{summary.length > 0 && <span>{summary.join(" · ")}</span>}
					{number !== undefined && (
						<>
							{summary.length > 0 && <span aria-hidden="true">·</span>}
							{t`writes`}
							<span className="rounded-md bg-accent px-2 py-0.5 text-xs font-semibold text-foreground">
								{t`v${i18n.number(number + 1)}`}
							</span>
						</>
					)}
				</span>
				<Button
					type="button"
					variant="ghost"
					size="lg"
					disabled={busy}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button
					type="button"
					size="lg"
					disabled={
						busy ||
						!settled ||
						!canWrite ||
						refusal?.stale === true ||
						(lagging && !unchanged)
					}
					onClick={importSheet}
				>
					{plural(overCap ? mapped.length : ready.length, {
						one: "Import # series",
						other: "Import # series",
					})}
				</Button>
			</DialogFooter>
			<ImportSheetGuard
				open={guarding}
				onOpenChange={(next) => (next ? setGuarding(true) : closeGuard())}
				attribute={guarded?.attribute ?? attribute}
				components={guarded?.replaced.map((at) => at.component) ?? []}
				cells={guarded?.cells ?? 0}
				busy={sending}
				refused={discardRefused}
				onDiscard={discardEdits}
				onSave={saveDraft}
			/>
		</div>
	);
}
