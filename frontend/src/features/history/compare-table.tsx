import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type {
	ComponentTypeSummary,
	FieldDescription,
	NetworkVersionComparison,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useId } from "react";
import {
	COMPARE_COMPARE,
	COMPARE_GRID,
	COMPARE_NAME,
	COMPARE_VALUE,
} from "@/features/history/constants";
import { useSectionText } from "@/features/history/use-section-text";
import {
	type CompareAttribute,
	type CompareGroup,
	compareGroups,
	type PlainRow,
	type SectionGroup,
	type SectionList,
} from "@/features/history/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel, weightingLabel } from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { componentTypeLink } from "@/features/shell/tab-links";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty";
import { ArrowRightIcon, ChevronRightIcon } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

const VALUE_LINK =
	"block truncate tabular-nums underline-offset-4 hover:underline";

// The rows line up with COMPARE_GRID's tracks: across a width W, with 20px at each side
// and 16px between tracks, Base starts at 35%W + 11.6px and Compare at 60%W + 5.6px.
// Chromium ignores a calc() column width, so the columns are 35/25/25/15% and the
// cells' start padding makes up the pixels. Below lg the rows show their own headers.
const ROW_NAME =
	"truncate py-1.5 ps-5 pe-4 text-start font-normal text-foreground-secondary lg:ps-15.5";

const ROW_BASE = "truncate py-1.5 ps-3 pe-2.5";

const ROW_COMPARE = "truncate py-1.5 ps-1.5 pe-4";

const ROW_DELTA = "py-1.5 pe-5 text-end whitespace-nowrap";

function useNumber() {
	const { i18n } = useLingui();
	// A change smaller than the sixth decimal place still shows as a change.
	return (value: number) => shownNumber(i18n, value);
}

// `detail` spells out what `text` sums up, such as a curve's points.
function useShown() {
	const { t, i18n } = useLingui();
	const number = (value: unknown) =>
		typeof value === "number"
			? i18n.number(value, { maximumSignificantDigits: 15 })
			: String(value);
	// A curve's breakpoints are JSON keys, so a number arrives as text.
	const point = (x: string) =>
		x.trim() !== "" && Number.isFinite(Number(x)) ? number(Number(x)) : x;
	return (
		value: unknown,
		field: FieldDescription | undefined,
	): { text: string; detail?: string } => {
		if (value === null || value === undefined) return { text: t`default` };
		if (value === "") return { text: t`(empty)` };
		if (typeof value === "number") return { text: number(value) };
		if (typeof value === "boolean") {
			return { text: value ? t`true` : t`false` };
		}
		if (typeof value === "object") {
			if (field?.curve != null && !Array.isArray(value)) {
				const points = Object.entries(value).sort(
					([a], [b]) => Number(a) - Number(b) || (a < b ? -1 : 1),
				);
				return {
					text: t`curve · ${plural(points.length, { one: "# point", other: "# points" })}`,
					detail: points
						.map(([x, y]) => `${point(x)}: ${number(y)}`)
						.join("; "),
				};
			}
			return { text: JSON.stringify(value) };
		}
		return { text: String(value) };
	};
}

// A label that only repeats the field name, whatever its case, shows as the key with no chip.
function fieldTitle(field: string, display: string | undefined) {
	const label = (display ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
	return label && label.toLowerCase() !== field.toLowerCase()
		? { label, key: field }
		: { label: field, key: null };
}

function useChangesTo() {
	const { t } = useLingui();
	return (count: number, words: string) =>
		t`${plural(count, {
			one: `# change to ${words}`,
			other: `# changes to ${words}`,
		})}`;
}

function Delta({ from, to }: { from: unknown; to: unknown }) {
	const number = useNumber();
	if (typeof from !== "number" || typeof to !== "number" || from === to) {
		return <td className={ROW_DELTA} />;
	}
	const size = number(Math.abs(to - from));
	const rising = to > from;
	return (
		<td
			className={cn(
				ROW_DELTA,
				"tabular-nums",
				rising ? "text-success" : "text-destructive",
			)}
		>
			{rising ? `↑ +${size}` : `↓ −${size}`}
		</td>
	);
}

function CompareRowsTable({
	id,
	label,
	section = false,
	children,
}: {
	id?: string;
	label: string;
	section?: boolean;
	children: ReactNode;
}) {
	const { t } = useLingui();
	return (
		<table
			id={id}
			aria-label={label}
			className="w-full table-fixed border-t border-dashed"
		>
			<colgroup>
				<col className="w-3/10 lg:w-7/20" />
				<col className="w-1/4" />
				{section ? <col /> : <col className="w-1/4" />}
				{!section && <col className="w-1/5 lg:w-3/20" />}
			</colgroup>
			<thead className="text-xs font-medium text-muted-foreground lg:sr-only">
				<tr>
					<th scope="col" className="p-0">
						<span className="sr-only">{section ? t`Field` : t`Component`}</span>
					</th>
					<th scope="col" className={cn(ROW_BASE, "text-start font-medium")}>
						{t`Base`}
					</th>
					<th scope="col" className={cn(ROW_COMPARE, "text-start font-medium")}>
						{t`Compare`}
					</th>
					{!section && (
						<th scope="col" className="p-0">
							<span className="sr-only">{t`Delta`}</span>
						</th>
					)}
				</tr>
			</thead>
			<tbody>{children}</tbody>
		</table>
	);
}

function CompareTableRow({
	heading,
	label,
	count,
	open,
	onToggle,
	section = false,
	children,
}: {
	heading: ReactNode;
	label: string;
	count: string;
	open: boolean;
	onToggle: () => void;
	section?: boolean;
	children: ReactNode;
}) {
	const rows = useId();
	return (
		<div className="border-b last:border-b-0">
			<button
				type="button"
				aria-expanded={open}
				aria-controls={open ? rows : undefined}
				onClick={onToggle}
				className={cn(
					COMPARE_GRID,
					"w-full items-center px-5 py-3 text-start transition-colors hover:bg-accent/50",
					open && "bg-accent hover:bg-accent",
				)}
			>
				<span className={cn(COMPARE_NAME, "flex items-center gap-2 ps-5")}>
					<ChevronRightIcon
						aria-hidden
						className={cn(
							"size-3.5 shrink-0 text-foreground-faint transition-transform",
							open && "rotate-90",
						)}
					/>
					<span className="min-w-0 truncate">{heading}</span>
				</span>{" "}
				<span
					className={cn(
						COMPARE_VALUE,
						COMPARE_COMPARE,
						"text-muted-foreground",
					)}
				>
					<span aria-hidden>{count}</span>
				</span>
			</button>
			{open && (
				<CompareRowsTable id={rows} label={label} section={section}>
					{children}
				</CompareRowsTable>
			)}
		</div>
	);
}

function CompareTableGroup({
	project,
	name,
	group,
	label,
	fieldOf,
	versions,
	baseLinked,
	open,
	onToggle,
}: {
	project: string;
	name: string;
	group: CompareGroup;
	label: string;
	fieldOf: (field: string) => FieldDescription | undefined;
	versions: { from: string | null; to: string | null };
	baseLinked: boolean;
	open: ReadonlySet<string>;
	onToggle: (key: string) => void;
}) {
	const { t, i18n } = useLingui();
	const shown = useShown();
	const { token } = group;
	const at = (version: string | null, only?: string) =>
		componentTypeLink(project, name, version, token, only);
	const presence = [
		{
			kind: "added",
			names: group.added,
			title: t`${plural(group.added.length, {
				one: "# component added",
				other: "# components added",
			})}`,
			label: t`Components added`,
			count: t`${i18n.number(group.added.length)} added`,
			base: "—",
			compare: t`Added`,
		},
		{
			kind: "removed",
			names: group.removed,
			title: t`${plural(group.removed.length, {
				one: "# component removed",
				other: "# components removed",
			})}`,
			label: t`Components removed`,
			count: t`${i18n.number(group.removed.length)} removed`,
			base: t`Present`,
			compare: t`Removed`,
		},
	];
	const changesTo = useChangesTo();
	const attributeRow = ({ field, rows }: CompareAttribute) => {
		const description = fieldOf(field);
		const { label: shownLabel, key } = fieldTitle(
			field,
			description?.display_name,
		);
		const words = key === null ? shownLabel : `${shownLabel} ${key}`;
		const id = `${token}|field:${field}`;
		return (
			<CompareTableRow
				key={id}
				heading={
					<>
						{changesTo(rows.length, shownLabel)}
						{key !== null && (
							<>
								{" "}
								<span className="ms-0.5 font-mono text-xs text-foreground-faint">
									{key}
								</span>
							</>
						)}
					</>
				}
				label={t`${label} · ${words}`}
				count={t`${i18n.number(rows.length)} changed`}
				open={open.has(id)}
				onToggle={() => onToggle(id)}
			>
				{rows.map((row) => (
					<tr key={row.name}>
						<th scope="row" className={ROW_NAME}>
							{row.name}
						</th>
						{(["from", "to"] as const).map((side) => {
							const { text, detail } = shown(row[side], description);
							const value = detail === undefined ? text : `${text} (${detail})`;
							const component = row.name;
							return (
								<td
									key={side}
									className={cn(
										side === "from"
											? cn(ROW_BASE, "text-muted-foreground")
											: cn(ROW_COMPARE, "text-foreground"),
									)}
								>
									{side === "from" && !baseLinked ? (
										<span
											title={detail}
											className="block truncate tabular-nums"
										>
											{text}
											{detail !== undefined && (
												<span className="sr-only"> ({detail})</span>
											)}
										</span>
									) : (
										<Link
											{...at(versions[side], component)}
											aria-label={
												side === "from"
													? t`${component}, ${words}, Base: ${value}`
													: t`${component}, ${words}, Compare: ${value}`
											}
											title={detail}
											className={VALUE_LINK}
										>
											{text}
										</Link>
									)}
								</td>
							);
						})}
						<Delta from={row.from} to={row.to} />
					</tr>
				))}
			</CompareTableRow>
		);
	};
	return (
		<div data-type={token} className="border-b">
			<div className="sticky top-0 z-10 flex h-10 items-center justify-between border-b bg-muted px-5">
				<h3 className="flex items-center gap-2 text-sm font-semibold">
					<ComponentGlyph glyph={group.glyph} />
					{label}
				</h3>
				<Link
					{...at(versions.to)}
					aria-label={t`Open table for ${label}`}
					onClick={() => track("change_opened", { section: "components" })}
					className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap text-brand underline-offset-4 hover:underline"
				>
					{t`Open table`}
					<ArrowRightIcon aria-hidden className="size-3.5" />
				</Link>
			</div>
			{group.attributes.map(attributeRow)}
			{presence.map(
				({ kind, names, title, label: words, count, base, compare }) => {
					const id = `${token}|presence:${kind}`;
					return (
						names.length > 0 && (
							<CompareTableRow
								key={id}
								heading={title}
								label={t`${label} · ${words}`}
								count={count}
								open={open.has(id)}
								onToggle={() => onToggle(id)}
							>
								{names.map((component) => (
									<tr key={component}>
										<th scope="row" className={ROW_NAME}>
											{component}
										</th>
										<td className={cn(ROW_BASE, "text-muted-foreground")}>
											{base}
										</td>
										<td className={ROW_COMPARE}>{compare}</td>
										<td className={ROW_DELTA} />
									</tr>
								))}
							</CompareTableRow>
						)
					);
				},
			)}
		</div>
	);
}

function PlainSectionRow({ row }: { row: PlainRow }) {
	const { t } = useLingui();
	const text = useSectionText();
	const context = !row.counted;
	if (row.kind === "labels-differ" || row.kind === "values-differ") {
		const name =
			row.kind === "labels-differ"
				? t`Labels`
				: row.name === undefined
					? t`Weightings`
					: weightingLabel(row.name);
		return (
			<tr>
				<th scope="row" className={ROW_NAME}>
					{name}
				</th>
				<td colSpan={2} className={cn(ROW_BASE, "text-foreground")}>
					{row.kind === "labels-differ" ? t`Labels differ` : t`Values differ`}
				</td>
			</tr>
		);
	}
	const [name, from, to] =
		row.kind === "timesteps"
			? [
					{ count: t`Snapshots`, first: t`Start`, last: t`End` }[row.field],
					text.stamp(row.from),
					text.stamp(row.to),
				]
			: row.kind === "weighting"
				? [
						weightingLabel(row.name),
						text.weighting(row.from),
						text.weighting(row.to),
					]
				: [t`Description`, text.words(row.from), text.words(row.to)];
	return (
		<tr>
			<th scope="row" className={ROW_NAME}>
				{name}
				{context && <span className="sr-only"> {t`(unchanged)`}</span>}
			</th>
			<td className={cn(ROW_BASE, "text-muted-foreground")} title={from}>
				{from}
			</td>
			<td
				className={cn(
					ROW_COMPARE,
					context ? "text-muted-foreground" : "text-foreground",
				)}
				title={to}
			>
				{to}
			</td>
		</tr>
	);
}

function CompareSectionList({
	label,
	list,
	declared,
	open,
	onToggle,
}: {
	label: string;
	list: SectionList;
	declared: readonly ComponentTypeSummary[] | undefined;
	open: ReadonlySet<string>;
	onToggle: (key: string) => void;
}) {
	const { t, i18n } = useLingui();
	const text = useSectionText();
	const n = list.rows.length;
	const total = i18n.number(n);
	const changesTo = useChangesTo();
	const field = list.field ?? "";
	const words =
		{
			expression: t`Expression`,
			unit: t`Unit`,
			description: t`Description`,
		}[field] ?? field;
	const presence = (kind: "added" | "removed"): [string, string] => {
		switch (list.section) {
			case "constraints":
				return kind === "added"
					? [
							t`${plural(n, { one: "# constraint added", other: "# constraints added" })}`,
							t`Constraints added`,
						]
					: [
							t`${plural(n, { one: "# constraint removed", other: "# constraints removed" })}`,
							t`Constraints removed`,
						];
			case "derived_values":
				return kind === "added"
					? [
							t`${plural(n, { one: "# custom statistic added", other: "# custom statistics added" })}`,
							t`Custom statistics added`,
						]
					: [
							t`${plural(n, { one: "# custom statistic removed", other: "# custom statistics removed" })}`,
							t`Custom statistics removed`,
						];
			case "series":
				return kind === "added"
					? [t`${total} series added`, t`Series added`]
					: [t`${total} series removed`, t`Series removed`];
		}
	};
	const [title, tableLabel] =
		list.kind === "field"
			? [changesTo(n, words), words]
			: list.kind === "length"
				? [t`${total} series changed length`, t`Changed length`]
				: presence(list.kind);
	const count =
		list.kind === "added"
			? t`${i18n.number(n)} added`
			: list.kind === "removed"
				? t`${i18n.number(n)} removed`
				: t`${i18n.number(n)} changed`;
	return (
		<CompareTableRow
			heading={title}
			label={t`${label} · ${tableLabel}`}
			count={count}
			open={open.has(list.id)}
			onToggle={() => onToggle(list.id)}
			section
		>
			{list.rows.map((row) => {
				const length = (value: number | undefined) =>
					value === undefined ? undefined : text.values(value);
				const [from, to] =
					list.kind === "added"
						? ["—", length(row.length) ?? t`Added`]
						: list.kind === "removed"
							? [
									length(row.length) ?? t`Present`,
									row.length === undefined ? t`Removed` : "—",
								]
							: list.kind === "length"
								? [length(Number(row.from)), length(Number(row.to))]
								: [text.words(row.from), text.words(row.to)];
				const identity = row.series;
				const singular =
					identity === undefined
						? ""
						: (declared?.find((type) => type.url_token === identity.type)
								?.component_type ?? identity.type);
				return (
					<tr key={row.key}>
						<th scope="row" className={ROW_NAME}>
							{identity === undefined ? (
								row.name
							) : (
								<>
									{`${singular}.${identity.attribute}`}{" "}
									<span className="text-foreground-faint">{row.name}</span>
								</>
							)}
						</th>
						<td className={cn(ROW_BASE, "text-muted-foreground")} title={from}>
							{from}
						</td>
						<td className={cn(ROW_COMPARE, "text-foreground")} title={to}>
							{to}
						</td>
					</tr>
				);
			})}
		</CompareTableRow>
	);
}

function CompareSectionGroup({
	group,
	declared,
	open,
	onToggle,
}: {
	group: SectionGroup;
	declared: readonly ComponentTypeSummary[] | undefined;
	open: ReadonlySet<string>;
	onToggle: (key: string) => void;
}) {
	const { t } = useLingui();
	const { section } = group;
	const label = {
		timesteps: t`Time axis`,
		snapshot_weightings: t`Snapshot weightings`,
		description: t`Description`,
		constraints: t`Custom constraints`,
		derived_values: t`Custom statistics`,
		series: t`Series`,
	}[section];
	return (
		<div data-type={section} className="border-b">
			<div className="sticky top-0 z-10 flex h-10 items-center border-b bg-muted px-5">
				<h3 className="flex items-center gap-2 text-sm font-semibold">
					<ComponentGlyph
						glyph={section === "constraints" ? "constraint" : "generic"}
					/>
					{label}
				</h3>
			</div>
			{group.plain.length > 0 && (
				<CompareRowsTable label={label} section>
					{group.plain.map((row) => (
						<PlainSectionRow key={row.key} row={row} />
					))}
				</CompareRowsTable>
			)}
			{group.lists.map((list) => (
				<CompareSectionList
					key={list.id}
					label={label}
					list={list}
					declared={declared}
					open={open}
					onToggle={onToggle}
				/>
			))}
			{section === "series" && (
				<p className="px-5 py-2 text-xs text-muted-foreground">
					{t`Series are compared by length, not by value.`}
				</p>
			)}
		</div>
	);
}

export function CompareTable({
	project,
	name,
	comparison,
	sections,
	current,
	declared,
	fieldsOf,
	open,
	onToggle,
	draft = false,
}: {
	project: string;
	name: string;
	comparison: NetworkVersionComparison;
	sections: readonly SectionGroup[];
	current: string | undefined;
	declared: readonly ComponentTypeSummary[] | undefined;
	fieldsOf: (token: string) => readonly FieldDescription[] | undefined;
	open: ReadonlySet<string>;
	onToggle: (key: string) => void;
	// Compare is the draft on Current. Base is then Current too, whose tabs show the
	// draft, so Base values link nowhere.
	draft?: boolean;
}) {
	const { t } = useLingui();
	const groups = compareGroups(comparison.components, declared, (token) =>
		fieldsOf(token)?.map((field) => field.name),
	);
	const atVersion = (id: string) => (id === current ? null : id);
	const versions = {
		from: atVersion(comparison.from.version_id),
		to: atVersion(comparison.to.version_id),
	};
	if (groups.length === 0 && sections.length === 0) {
		return (
			<Empty className="flex-none gap-1 py-16">
				<EmptyHeader className="gap-1">
					<EmptyTitle className="font-semibold">
						{draft ? t`No differences to show` : t`No differences`}
					</EmptyTitle>
					<EmptyDescription>
						{draft
							? t`Your draft's changes don't change anything this comparison lists.`
							: t`These versions hold the same inputs.`}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}
	return (
		<ScrollArea className="min-h-0 flex-1" viewportClassName="scroll-pt-10">
			<div className="pb-16">
				{groups.map((group) => (
					<CompareTableGroup
						key={group.token}
						project={project}
						name={name}
						group={group}
						label={typeLabel(group.token)}
						fieldOf={(field) =>
							fieldsOf(group.token)?.find((each) => each.name === field)
						}
						versions={versions}
						baseLinked={!draft}
						open={open}
						onToggle={onToggle}
					/>
				))}
				{sections.map((group) => (
					<CompareSectionGroup
						key={group.section}
						group={group}
						declared={declared}
						open={open}
						onToggle={onToggle}
					/>
				))}
			</div>
		</ScrollArea>
	);
}
