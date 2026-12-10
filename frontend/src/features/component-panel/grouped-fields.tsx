import { useLingui } from "@lingui/react/macro";
import {
	type ReactNode,
	useEffect,
	useEffectEvent,
	useId,
	useState,
} from "react";
import { GROUPS } from "@/features/component-panel/constants";
import type { PanelField } from "@/features/component-panel/panel-fields";
import { useGroupNames } from "@/features/component-panel/use-group-names";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/collapsible";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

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
	searchable = false,
	allGroups,
	onAllGroupsChange,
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
	// Shows the Add a field search between Required and the groups.
	searchable?: boolean;
	// The groups showing All, held by a host that outlives this component, so a remount
	// keeps them.
	allGroups?: ReadonlySet<string>;
	onAllGroupsChange?: (group: string, all: boolean) => void;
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
				<div className="border-b px-4 py-2">
					<InputGroup className="h-9 rounded-lg border-dashed">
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
				if (inGroup.length === 0 && heldHere.length === 0) return null;
				const title = group === null ? t`Other` : groupName[group];
				// Hidden, not unmounted, so a form keeps each field's input and its check.
				return (
					<div
						key={group ?? ""}
						hidden={searching && !inGroup.some(matches)}
						className="contents"
					>
						{inGroup.length === 0 ? (
							<PanelSection
								title={title}
								count={countOf(inGroup, heldHere)}
								folds={false}
							>
								{null}
							</PanelSection>
						) : (
							<FieldGroup
								title={title}
								initialAll={allGroups?.has(group ?? "") ?? false}
								onAllChange={(all) => onAllGroupsChange?.(group ?? "", all)}
								fields={inGroup}
								count={countOf(inGroup, heldHere)}
								isSet={isSet}
								kept={kept}
								matches={searching ? matches : undefined}
								reveal={reveal}
								renderField={renderField}
							/>
						)}
					</div>
				);
			})}
		</>
	);
}

function PanelSection({
	title,
	count,
	round = 0,
	opens = false,
	folds = true,
	children,
}: {
	title: string;
	count: { set: number; total: number };
	round?: number;
	opens?: boolean;
	// False for a section with no rows to fold, which is a header and its count.
	folds?: boolean;
	children: ReactNode;
}) {
	const { t, i18n } = useLingui();
	const heading = useId();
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
			open={open}
			onOpenChange={setOpen}
			render={<section aria-labelledby={heading} className="border-b px-4" />}
		>
			<CollapsibleTrigger className="group/fold flex h-11 w-full items-center gap-2 text-start text-sm font-medium">
				<span id={heading}>{title}</span>
				<span className="flex-1 font-normal text-muted-foreground text-xs">
					{t`${set} of ${total} set`}
				</span>
				<ChevronUpIcon className="size-3.5 rotate-180 text-muted-foreground transition-transform group-data-panel-open/fold:rotate-0" />
			</CollapsibleTrigger>
			{/* Kept mounted, so a folded field in a form keeps its input and its check. */}
			<CollapsibleContent keepMounted className="flex flex-col gap-4 pt-2 pb-4">
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
}

function FieldGroup({
	title,
	initialAll,
	onAllChange,
	fields,
	count,
	isSet,
	kept,
	matches,
	reveal,
	renderField,
}: {
	title: string;
	initialAll: boolean;
	onAllChange: (all: boolean) => void;
	fields: readonly PanelField[];
	count: { set: number; total: number };
	isSet: (each: PanelField) => boolean;
	kept: ReadonlySet<string>;
	// Set while a search runs, when only its matches show.
	matches?: (each: PanelField) => boolean;
	reveal?: Reveal;
	renderField: (each: PanelField) => ReactNode;
}) {
	const { t, i18n } = useLingui();
	const heading = useId();
	const [all, setAll] = useState(initialAll);
	const reportAll = useEffectEvent(onAllChange);
	useEffect(() => reportAll(all), [all]);
	const setNames = () =>
		new Set(fields.filter(isSet).map((each) => each.field.name));
	// A field stays in Set once it is shown there, so one cleared to be retyped does not
	// unmount under the cursor; toggling the header settles the list again.
	const [shown, setShown] = useState<ReadonlySet<string>>(setNames);
	const unshown = fields.filter(
		(each) => isSet(each) && !shown.has(each.field.name),
	);
	if (unshown.length > 0)
		setShown(new Set([...shown, ...unshown.map((each) => each.field.name)]));
	const inSet = (each: PanelField) =>
		each.usual ||
		kept.has(each.field.name) ||
		shown.has(each.field.name) ||
		isSet(each);
	const visible = (each: PanelField) =>
		matches === undefined ? all || inSet(each) : matches(each);
	const round = reveal?.round ?? 0;
	const [seen, setSeen] = useState(round);
	if (round !== seen) {
		setSeen(round);
		const invalid = fields.filter((each) =>
			reveal?.fields.has(each.field.name),
		);
		if (invalid.some((each) => !visible(each))) setAll(true);
	}
	// A search hides, not unmounts, so a form keeps each field's input and its check.
	const mounted = fields.filter((each) => all || inSet(each) || visible(each));
	const ViewIcon = all ? ChevronUpIcon : ChevronDownIcon;
	return (
		<section aria-labelledby={heading} className="border-b px-4">
			<Tooltip>
				<TooltipTrigger
					render={
						<button
							type="button"
							aria-expanded={all}
							className="flex h-11 w-full items-center gap-2 text-start text-sm"
						/>
					}
					onClick={() => {
						if (all) setShown(setNames());
						setAll(!all);
					}}
				>
					<span id={heading} className="font-medium">
						{title}
					</span>
					<span className="flex-1 text-muted-foreground text-xs">
						{t`${i18n.number(count.set)} of ${i18n.number(count.total)} set`}
					</span>
					<ViewIcon className="size-3.5 text-muted-foreground" />
				</TooltipTrigger>
				<TooltipContent>
					{all
						? t`Showing all fields. Click to show set fields only.`
						: t`Showing set fields. Click to show all.`}
				</TooltipContent>
			</Tooltip>
			<div
				hidden={!mounted.some(visible)}
				className="flex flex-col gap-4 pt-2 pb-4"
			>
				{mounted.map((each) => (
					<div
						key={each.field.name}
						hidden={!visible(each)}
						className="contents"
					>
						{renderField(each)}
					</div>
				))}
			</div>
		</section>
	);
}
