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
	COMPARE_BASE,
	COMPARE_COMPARE,
	COMPARE_DELTA,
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

const ROW = cn(COMPARE_GRID, "px-5 py-1.5");

const ROW_NAME = cn(
	COMPARE_NAME,
	"truncate ps-10.5 text-start font-normal text-foreground-secondary",
);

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

function useShown() {
	const { t, i18n } = useLingui();
	return (value: unknown, field: FieldDescription | undefined): string => {
		if (value === null || value === undefined) return t`default`;
		if (value === "") return t`(empty)`;
		if (typeof value === "number") {
			return i18n.number(value, { maximumSignificantDigits: 15 });
		}
		if (typeof value === "boolean") return value ? t`true` : t`false`;
		if (typeof value === "object") {
			if (field?.curve != null && !Array.isArray(value)) {
				const points = Object.keys(value).length;
				return t`curve · ${plural(points, { one: "# point", other: "# points" })}`;
			}
			return JSON.stringify(value);
		}
		return String(value);
	};
}

function fieldTitle(field: string, display: string | undefined) {
	const label = (display ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim();
	return label && label.toLowerCase() !== field.toLowerCase()
		? { label, key: field }
		: { label: field, key: null };
}

function Delta({ from, to }: { from: unknown; to: unknown }) {
	const number = useNumber();
	if (typeof from !== "number" || typeof to !== "number" || from === to) {
		return <td className={COMPARE_DELTA} />;
	}
	const size = number(Math.abs(to - from));
	const rising = to > from;
	return (
		<td
			className={cn(
				COMPARE_DELTA,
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
					{count}
				</span>
			</button>
			{open && (
				<table
					id={rows}
					aria-label={label}
					className="block w-full border-t border-dashed py-1"
				>
					<thead className="sr-only">
						<tr>
							<th scope="col">{t`Component`}</th>
							<th scope="col">{t`Base`}</th>
							<th scope="col">{t`Compare`}</th>
							<th scope="col">{t`Delta`}</th>
						</tr>
					</thead>
					<tbody className="block">{children}</tbody>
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
		const { label: words, key } = fieldTitle(field, description?.display_name);
		const id = `${token}|field:${field}`;
		return (
			<CompareTableRow
				key={id}
				heading={
					<>
						{t`${plural(rows.length, {
							one: `# change to ${words}`,
							other: `# changes to ${words}`,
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
				label={words}
				count={t`${i18n.number(rows.length)} changed`}
				open={open.has(id)}
				onToggle={() => onToggle(id)}
			>
				{rows.map((row) => (
					<tr key={row.name} className={ROW}>
						<th scope="row" className={ROW_NAME}>
							{row.name}
						</th>
						{(["from", "to"] as const).map((side) => {
							const value = shown(row[side], description);
							const component = row.name;
							return (
								<td
									key={side}
									className={cn(
										COMPARE_VALUE,
										side === "from"
											? cn(COMPARE_BASE, "text-muted-foreground")
											: "text-foreground",
									)}
								>
									<Link
										{...at(versions[side], component)}
										aria-label={
											side === "from"
												? t`${component}, ${words}, Base: ${value}`
												: t`${component}, ${words}, Compare: ${value}`
										}
										className={VALUE_LINK}
									>
										{value}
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
								label={words}
								count={count}
								open={open.has(id)}
								onToggle={() => onToggle(id)}
							>
								{names.map((component) => (
									<tr key={component} className={ROW}>
										<th scope="row" className={ROW_NAME}>
											{component}
										</th>
										<td
											className={cn(
												COMPARE_VALUE,
												COMPARE_BASE,
												"text-muted-foreground",
											)}
										>
											{base}
										</td>
										<td className={COMPARE_VALUE}>{compare}</td>
										<td className={COMPARE_DELTA} />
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
		<ScrollArea className="min-h-0 flex-1">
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
