import { useLingui } from "@lingui/react/macro";
import { useQueries } from "@tanstack/react-query";
import { getListFrameworkStandardTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	type RefObject,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	type DataGridEditorProps,
	editorPortalClass,
	enterMove,
} from "@/components/data-grid";
import { PopupContainer } from "@/components/popup-container";
import { useEditScope } from "@/features/components/use-edit-scope";
import { SetCellsContext } from "@/features/components/use-range-writes";
import {
	choiceLabel,
	keptAs,
	referenceRowsQueryOptions,
	referenceTargets,
	resetLabel,
} from "@/features/components/utils";
import { type DraftRow, overlayRows } from "@/features/drafts/draft";
import { useDraft } from "@/features/drafts/use-draft";
import { ReadFailed } from "@/features/networks/read-failed";
import { cn } from "@/lib/utils";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	useFilteredItems,
} from "@/ui/combobox";

// `name` null resets the field to its default.
interface Choice {
	name: string | null;
	label: string;
}

export function ReferenceEditor({
	row,
	colId,
	close,
	cell,
	typed,
	hidden,
	range,
}: DataGridEditorProps<DraftRow>) {
	const { t, i18n } = useLingui();
	const setCells = useContext(SetCellsContext);
	const { project, name, framework, tokens, fields, edit } = useEditScope();
	const container = useContext(PopupContainer);
	const field = fields.find((each) => each.name === colId);
	const targets = referenceTargets(field?.references ?? null, tokens);
	const catalogue = field?.references?.also_catalogue === true;
	const draft = useDraft(project, name);
	// Controlled, as Base UI rewrites an uncontrolled search to the pick, which resolves
	// only once the names arrive. Undefined until typed in, so the search shows the pick.
	const [query, setQuery] = useState(typed);
	const input = useRef<HTMLInputElement>(null);
	const retry = useRef<HTMLButtonElement>(null);
	const highlighted = useRef<Choice | undefined>(undefined);
	const navigated = useRef<Choice | undefined>(undefined);
	const firstMatch = useRef<Choice | undefined>(undefined);
	// Base UI queues no highlight for a search changed while it does not highlight.
	const searchedUnhighlighted = useRef(false);
	// Emptying the search clears the pick without closing; the clear is written when
	// the editor closes with the search still empty, unless a pick or Escape has already
	// settled it.
	const clearing = useRef({ pending: false, settled: false });
	const latest = useRef({ field, edit, row });
	useLayoutEffect(() => {
		latest.current = { field, edit, row };
	}, [field, edit, row]);
	useEffect(
		() => () => {
			const { pending, settled } = clearing.current;
			const { field, edit, row } = latest.current;
			if (pending && !settled && field !== undefined && field.required !== true)
				edit(row, field.name, null);
		},
		[],
	);
	const rows = useQueries({
		queries: targets.map((target) =>
			referenceRowsQueryOptions(project, name, target.token),
		),
	});
	const standard = useQueries({
		queries: catalogue
			? targets.map((target) =>
					getListFrameworkStandardTypesQueryOptions(framework, target.token),
				)
			: [],
	});
	if (field === undefined) return null;
	const reads = [...rows, ...standard];
	const failed = reads.filter(
		(read) => read.data === undefined && read.isError,
	);
	const pending = reads.some(
		(read) => read.data === undefined && !read.isError,
	);
	const highlighting = !pending && failed.length === 0;
	const components = targets
		.flatMap((target, index) =>
			overlayRows(
				draft,
				target.token,
				target.componentType,
				rows[index]?.data?.items ?? [],
			)
				.filter((each) => each.status !== "deleted")
				.map((each) => each.body.name),
		)
		.sort((a, b) => a.localeCompare(b));
	const allowed = field.allowed_values ?? undefined;
	const listed: Choice[] =
		allowed?.map((each) => ({ name: each.value, label: choiceLabel(each) })) ??
		[
			...new Set([
				...components,
				...standard.flatMap((read) =>
					(read.data?.items ?? []).map((each) => each.name),
				),
			]),
		].map((each) => ({ name: each, label: each }));
	const choices: Choice[] = [
		...listed,
		...(field.required === true
			? []
			: [{ name: null, label: resetLabel(i18n, field) }]),
	];
	const current = row.body[colId];
	const picked =
		choices.find((each) => each.name !== null && each.name === current) ?? null;
	// A stored value the list does not hold shows as the search's placeholder, so the
	// search still lists every choice, and stays unless a choice is picked.
	const unlisted =
		allowed !== undefined &&
		picked === null &&
		typeof current === "string" &&
		current !== ""
			? current
			: undefined;

	const label = field.display_name;
	const component = row.key;

	return (
		<div
			style={{ width: Math.max(cell.width, 224) }}
			// Capture, ahead of the grid, which would move to the next cell on Tab; while
			// the names cannot be read, Tab and Shift+Tab move between the search and
			// Try again. The grid never sees a key pressed in the portal, so Escape
			// there would close only the popup. Enter or Escape that ends a composition
			// is the IME's: Base UI already ignores keyCode 229, but the first-match pick
			// below would take its Enter. Base UI highlights a match only once the search
			// changes, so Enter on the character the grid handed in would pick nothing.
			onKeyDownCapture={(event) => {
				// Safari reports a composing IME's Enter by keyCode 229 alone.
				if (event.nativeEvent.isComposing || event.keyCode === 229) {
					if (event.key === "Enter" || event.key === "Escape")
						event.stopPropagation();
					return;
				}
				const first = firstMatch.current;
				// Base UI highlights the picked name again after a search is emptied, and the
				// first of every name before a search, so neither is taken as a choice here.
				if (
					event.key === "Enter" &&
					(event.ctrlKey || event.metaKey) &&
					range !== undefined &&
					setCells !== undefined &&
					highlighting
				) {
					const own = row.body[colId];
					const toRange =
						navigated.current !== undefined
							? navigated.current.name
							: query === undefined
								? unlisted !== undefined
									? undefined
									: typeof own === "string"
										? own
										: null
								: query.trim() === ""
									? null
									: first?.name;
					if (toRange === undefined) return;
					event.preventDefault();
					event.stopPropagation();
					clearing.current.settled = true;
					setCells(range, toRange ?? "");
					close();
					return;
				}
				if (
					event.key === "Enter" &&
					event.target === input.current &&
					((typed !== undefined && query === typed) ||
						searchedUnhighlighted.current) &&
					highlighted.current === undefined &&
					first !== undefined &&
					highlighting
				) {
					event.preventDefault();
					event.stopPropagation();
					clearing.current.settled = true;
					edit(row, field.name, first.name);
					close(enterMove(event), keptAs(field.name, first.name));
					return;
				}
				// Base UI would close the popup on an Enter that picks nothing, then, once it
				// has gone, wipe the search to the empty pick.
				if (
					event.key === "Enter" &&
					event.target === input.current &&
					highlighted.current === undefined &&
					!highlighting
				) {
					event.preventDefault();
					event.stopPropagation();
					return;
				}
				if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					clearing.current.settled = true;
					close();
					return;
				}
				if (event.key !== "Tab" || retry.current === null) return;
				event.preventDefault();
				event.stopPropagation();
				(event.target === retry.current ? input : retry).current?.focus();
			}}
		>
			<Combobox<Choice>
				items={choices}
				defaultOpen
				// While names load or fail, a later character could highlight Reset alone.
				autoHighlight={highlighting}
				onItemHighlighted={(each, { reason }) => {
					highlighted.current = each;
					navigated.current = reason === "none" ? undefined : each;
				}}
				// Base UI lists every name while the search matches the pick, so a
				// character typed over the cell would not filter.
				value={typed === undefined ? picked : null}
				inputValue={query ?? picked?.label ?? ""}
				onInputValueChange={(text) => {
					navigated.current = undefined;
					if (!highlighting) searchedUnhighlighted.current = true;
					if (text !== "") clearing.current.pending = false;
					setQuery(text);
				}}
				itemToStringLabel={(each) => each.label}
				isItemEqualToValue={(a, b) => a.name === b.name}
				onValueChange={(choice, { event }) => {
					if (choice === null) {
						clearing.current.pending = true;
						return;
					}
					clearing.current.settled = true;
					edit(row, field.name, choice.name);
					close(
						event instanceof KeyboardEvent && event.key === "Enter"
							? enterMove(event)
							: undefined,
						keptAs(field.name, choice.name),
					);
				}}
			>
				<FirstMatch into={firstMatch} />
				<ComboboxInput
					ref={input}
					autoFocus
					aria-label={t`${label} of ${component}`}
					placeholder={
						unlisted ??
						(allowed === undefined ? t`Find a name…` : t`Find a value…`)
					}
					className="h-8 w-full"
				/>
				<ComboboxContent
					container={container}
					className={cn(editorPortalClass, hidden && "invisible")}
				>
					{failed.length > 0 && (
						<ReadFailed
							error={failed[0]?.error}
							retryRef={retry}
							onRetry={() => {
								input.current?.focus();
								for (const read of failed) void read.refetch();
							}}
							className="p-3"
						/>
					)}
					{!pending && failed.length === 0 && (
						<ComboboxEmpty>
							{allowed === undefined
								? t`No name matches.`
								: t`No value matches.`}
						</ComboboxEmpty>
					)}
					<ComboboxList>
						{(each: Choice) => (
							<ComboboxItem key={each.name ?? ""} value={each}>
								{each.label}
							</ComboboxItem>
						)}
					</ComboboxList>
					{pending && (
						<p className="py-2 text-center text-muted-foreground text-sm">
							{t`Loading…`}
						</p>
					)}
				</ComboboxContent>
			</Combobox>
		</div>
	);
}

function FirstMatch({ into }: { into: RefObject<Choice | undefined> }) {
	const first = useFilteredItems<Choice>()[0];
	useLayoutEffect(() => {
		into.current = first;
	});
	return null;
}
