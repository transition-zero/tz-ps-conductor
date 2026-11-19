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
import {
	type CompareAttribute,
	type CompareGroup,
	type CompareSection,
	compareGroups,
	otherChangedSections,
} from "@/features/history/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel } from "@/features/networks/utils";
import { componentTypeLink } from "@/features/shell/tab-links";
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
	return (value: number) => {
		const shown = i18n.number(value, { maximumFractionDigits: 6 });
		return value !== 0 && /^[-−]?0$/.test(shown)
			? i18n.number(value, { maximumSignificantDigits: 3 })
			: shown;
	};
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

function CompareTableRow({
	heading,
	label,
	count,
	open,
	onToggle,
	children,
}: {
	heading: ReactNode;
	label: string;
	count: string;
	open: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	const { t } = useLingui();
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
				<table
					id={rows}
					aria-label={label}
					className="w-full table-fixed border-t border-dashed"
				>
					<colgroup>
						<col className="w-3/10 lg:w-7/20" />
						<col className="w-1/4" />
						<col className="w-1/4" />
						<col className="w-1/5 lg:w-3/20" />
					</colgroup>
					<thead className="text-xs font-medium text-muted-foreground lg:sr-only">
						<tr>
							<th scope="col" className="p-0">
								<span className="sr-only">{t`Component`}</span>
							</th>
							<th
								scope="col"
								className={cn(ROW_BASE, "text-start font-medium")}
							>
								{t`Base`}
							</th>
							<th
								scope="col"
								className={cn(ROW_COMPARE, "text-start font-medium")}
							>
								{t`Compare`}
							</th>
							<th scope="col" className="p-0">
								<span className="sr-only">{t`Delta`}</span>
							</th>
						</tr>
					</thead>
					<tbody>{children}</tbody>
				</table>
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
	open,
	onToggle,
}: {
	project: string;
	name: string;
	group: CompareGroup;
	label: string;
	fieldOf: (field: string) => FieldDescription | undefined;
	versions: { from: string | null; to: string | null };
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
						{t`${plural(rows.length, {
							one: `# change to ${shownLabel}`,
							other: `# changes to ${shownLabel}`,
						})}`}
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

export function CompareTable({
	project,
	name,
	comparison,
	current,
	declared,
	fieldsOf,
	open,
	onToggle,
}: {
	project: string;
	name: string;
	comparison: NetworkVersionComparison;
	current: string | undefined;
	declared: readonly ComponentTypeSummary[] | undefined;
	fieldsOf: (token: string) => readonly FieldDescription[] | undefined;
	open: ReadonlySet<string>;
	onToggle: (key: string) => void;
}) {
	const { t } = useLingui();
	const groups = compareGroups(comparison.components, declared, (token) =>
		fieldsOf(token)?.map((field) => field.name),
	);
	const others = otherChangedSections(comparison);
	const atVersion = (id: string) => (id === current ? null : id);
	const versions = {
		from: atVersion(comparison.from.version_id),
		to: atVersion(comparison.to.version_id),
	};
	const sectionNames: Record<CompareSection, string> = {
		timesteps: t`time axis`,
		snapshot_weightings: t`snapshot weightings`,
		description: t`description`,
		constraints: t`custom constraints`,
		derived_values: t`derived values`,
		series: t`series`,
	};

	if (groups.length === 0 && others.length === 0) {
		return (
			<Empty className="flex-none gap-1 py-16">
				<EmptyHeader className="gap-1">
					<EmptyTitle className="font-semibold">{t`No differences`}</EmptyTitle>
					<EmptyDescription>{t`These versions hold the same inputs.`}</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}
	const also = others.map((section) => sectionNames[section]).join(", ");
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
						open={open}
						onToggle={onToggle}
					/>
				))}
				{others.length > 0 && (
					<p className="px-5 py-4 text-sm text-muted-foreground">
						{t`Also changed: ${also}`}
					</p>
				)}
			</div>
		</ScrollArea>
	);
}
