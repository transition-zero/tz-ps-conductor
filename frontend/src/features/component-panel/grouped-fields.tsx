import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useId, useState } from "react";
import { GROUPS } from "@/features/component-panel/constants";
import type { PanelField } from "@/features/component-panel/panel-fields";
import { useGroupNames } from "@/features/component-panel/use-group-names";
import { Button } from "@/ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import { ChevronUpIcon, SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";

// The fields a failed submit found invalid; each round opens the sections holding them.
export interface Reveal {
	round: number;
	fields: ReadonlySet<string>;
	lead: boolean;
}

export function GroupedFields({
	listed,
	renderField,
	lead,
	leadSet = false,
	isSet,
	unlisted = [],
	reveal,
	all,
	onShowAll,
	searchable = false,
}: {
	listed: readonly PanelField[];
	renderField: (each: PanelField) => ReactNode;
	// Rows at the head of Required, ahead of the required fields.
	lead?: ReactNode;
	leadSet?: boolean;
	isSet: (each: PanelField) => boolean;
	// Fields with a value the panel holds but does not list, counted as set.
	unlisted?: readonly PanelField[];
	reveal?: Reveal;
	all: boolean;
	onShowAll: () => void;
	// Shows the Add a field search between Required and the groups.
	searchable?: boolean;
}) {
	const { t } = useLingui();
	const groupName = useGroupNames();
	const [query, setQuery] = useState("");
	// Matches given a value during a search, which stay shown once it is cleared.
	const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
	const needle = query.trim().toLowerCase();
	const matches = (each: PanelField) =>
		each.field.name.toLowerCase().includes(needle) ||
		each.field.display_name.toLowerCase().includes(needle) ||
		(each.field.description ?? "").toLowerCase().includes(needle) ||
		(each.field.unit ?? "").toLowerCase() === needle;
	const searching = needle !== "";
	const required = listed.filter((each) => each.required);
	const optional = listed.filter((each) => !each.required);
	const found = searching ? optional.filter(matches) : [];
	const search = (next: string) => {
		const given = found.filter(isSet).map((each) => each.field.name);
		if (given.some((name) => !kept.has(name)))
			setKept(new Set([...kept, ...given]));
		setQuery(next);
	};
	const [seen, setSeen] = useState(reveal?.round ?? 0);
	if ((reveal?.round ?? 0) !== seen) {
		setSeen(reveal?.round ?? 0);
		search("");
	}
	const renderShown = (each: PanelField) => (
		<div
			key={each.field.name}
			hidden={searching && !matches(each)}
			className="contents"
		>
			{renderField(each)}
		</div>
	);
	const countOf = (
		fields: readonly PanelField[],
		hidden: readonly PanelField[],
		extra = 0,
		extraSet = 0,
	) => ({
		set: fields.filter(isSet).length + hidden.length + extraSet,
		total: fields.length + hidden.length + extra,
	});
	const holdsInvalid = (fields: readonly PanelField[]) =>
		reveal !== undefined &&
		fields.some((each) => reveal.fields.has(each.field.name));
	return (
		<>
			{(lead !== undefined || required.length > 0) && (
				<PanelSection
					title={t`Required`}
					count={
						lead === undefined
							? countOf(
									required,
									unlisted.filter((each) => each.required),
								)
							: countOf(
									required,
									unlisted.filter((each) => each.required),
									1,
									leadSet ? 1 : 0,
								)
					}
					round={reveal?.round ?? 0}
					opens={
						(reveal?.lead === true && lead !== undefined) ||
						holdsInvalid(required)
					}
				>
					{lead}
					{required.map(renderField)}
				</PanelSection>
			)}
			{searchable && optional.length > 0 && (
				<div className="border-b px-4 py-3">
					<InputGroup className="h-10 rounded-lg border-dashed">
						<InputGroupAddon className="ps-3">
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							type="search"
							value={query}
							onChange={(event) => search(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") event.preventDefault();
								if (event.key === "Escape" && query !== "") {
									event.preventDefault();
									search("");
								}
							}}
							placeholder={t`Add a field, e.g. ramp, reactance, MW`}
							aria-label={t`Add a field`}
							className="text-sm"
						/>
					</InputGroup>
					{searching && found.length === 0 && (
						<p role="status" className="pt-2 text-muted-foreground text-sm">
							{t`No other field matches “${query.trim()}”.`}
						</p>
					)}
				</div>
			)}
			{GROUPS.map((group) => {
				const inGroup = listed.filter(
					(each) => each.group === group && !each.required,
				);
				const heldHere = unlisted.filter(
					(each) => each.group === group && !each.required,
				);
				const shownHere = inGroup.filter(
					(each) =>
						all ||
						each.usual ||
						kept.has(each.field.name) ||
						(searching && matches(each)),
				);
				if (shownHere.length === 0 && heldHere.length === 0) return null;
				// Hidden, not unmounted, so a form keeps each field's input and its check.
				return (
					<div
						key={group ?? ""}
						hidden={searching && !shownHere.some(matches)}
						className="contents"
					>
						<PanelSection
							title={group === null ? t`Other` : groupName[group]}
							count={countOf(inGroup, heldHere)}
							round={reveal?.round ?? 0}
							opens={holdsInvalid(shownHere)}
							folds={shownHere.length > 0}
							held={searching}
						>
							{shownHere.map(renderShown)}
						</PanelSection>
					</div>
				);
			})}
			{!all &&
				!searching &&
				optional.some((each) => !each.usual && !kept.has(each.field.name)) && (
					<div className="px-4 py-3">
						<Button
							type="button"
							variant="outline"
							size="lg"
							className="w-full border-dashed text-primary hover:text-primary"
							onClick={onShowAll}
						>
							{t`${plural(listed.length, {
								one: "Show all # field",
								other: "Show all # fields",
							})}`}
						</Button>
					</div>
				)}
		</>
	);
}

function PanelSection({
	title,
	count,
	round = 0,
	opens = false,
	folds = true,
	held = false,
	children,
}: {
	title: string;
	count: { set: number; total: number };
	round?: number;
	opens?: boolean;
	// False for a section with no rows to fold, which is a header and its count.
	folds?: boolean;
	// Held open whatever the user last chose, as while a search shows matches.
	held?: boolean;
	children: ReactNode;
}) {
	const { t, i18n } = useLingui();
	const heading = useId();
	const counted = useId();
	const set = i18n.number(count.set);
	const total = i18n.number(count.total);
	const [open, setOpen] = useState(true);
	const [seen, setSeen] = useState(round);
	if (round !== seen) {
		setSeen(round);
		if (opens) setOpen(true);
	}
	if (!folds)
		return (
			<section
				aria-labelledby={heading}
				className="flex h-11 items-center gap-2 border-b px-4 text-sm"
			>
				<span id={heading} className="font-medium">
					{title}
				</span>
				<span className="font-normal text-muted-foreground text-xs">
					{t`${set} of ${total} set`}
				</span>
			</section>
		);
	return (
		<Collapsible
			open={held || open}
			onOpenChange={setOpen}
			render={<section aria-labelledby={heading} className="border-b px-4" />}
		>
			<CollapsibleTrigger
				aria-labelledby={heading}
				aria-describedby={counted}
				className="group/fold flex h-11 w-full items-center gap-2 text-start text-sm font-medium"
			>
				<span id={heading}>{title}</span>
				<span
					id={counted}
					className="flex-1 font-normal text-muted-foreground text-xs"
				>
					{t`${set} of ${total} set`}
				</span>
				<ChevronUpIcon className="size-3.5 rotate-180 text-muted-foreground transition-transform group-data-panel-open/fold:rotate-0" />
			</CollapsibleTrigger>
			{/* Kept mounted, so a folded field in a form keeps its input and its check. */}
			<CollapsibleContent keepMounted className="flex flex-col gap-4 pt-1 pb-4">
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}
