import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { NetworkVersionComparison } from "@tz-ps-conductor/sdk/generated/model";
import {
	getGetFrameworkComponentTypeQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { type ReactNode, useId, useState } from "react";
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

const VALUE_LINK = "truncate tabular-nums underline-offset-4 hover:underline";

function useShown() {
	const { t, i18n } = useLingui();
	return (value: unknown): string => {
		if (value === null || value === undefined) return t`default`;
		if (typeof value === "number") {
			return i18n.number(value, { maximumFractionDigits: 6 });
		}
		if (typeof value === "object") {
			const points = Object.keys(value).length;
			return t`curve · ${plural(points, { one: "# point", other: "# points" })}`;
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
	const { i18n } = useLingui();
	if (typeof from !== "number" || typeof to !== "number" || from === to) {
		return <span className={COMPARE_DELTA} />;
	}
	const size = i18n.number(Math.abs(to - from), { maximumFractionDigits: 6 });
	const rising = to > from;
	return (
		<span
			className={cn(
				COMPARE_DELTA,
				"tabular-nums",
				rising ? "text-success" : "text-destructive",
			)}
		>
			{rising ? `↑ +${size}` : `↓ −${size}`}
		</span>
	);
}

function CompareTableRow({
	title,
	count,
	open,
	onToggle,
	children,
}: {
	title: ReactNode;
	count: string;
	open: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	const list = useId();
	return (
		<div className="border-b last:border-b-0">
			<button
				type="button"
				aria-expanded={open}
				aria-controls={open ? list : undefined}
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
					<span className="min-w-0 truncate">{title}</span>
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
				<ul id={list} className="border-t border-dashed py-1">
					{children}
				</ul>
			)}
		</div>
	);
}

function CompareTableGroup({
	project,
	name,
	group,
	label,
	fieldLabel,
	versions,
	open,
	onToggle,
}: {
	project: string;
	name: string;
	group: CompareGroup;
	label: string;
	fieldLabel: (field: string) => string | undefined;
	versions: { from: string | null; to: string | null };
	open: ReadonlySet<string>;
	onToggle: (key: string) => void;
}) {
	const { t, i18n } = useLingui();
	const shown = useShown();
	const heading = useId();
	const { token } = group;
	const at = (version: string | null, only?: string) =>
		componentTypeLink(project, name, version, token, only);
	const attributeTitle = ({ field, rows }: CompareAttribute) => {
		const { label: words, key } = fieldTitle(field, fieldLabel(field));
		return (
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
		);
	};
	const presence = [
		{
			kind: "added",
			names: group.added,
			title: t`${plural(group.added.length, {
				one: "# component added",
				other: "# components added",
			})}`,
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
			count: t`${i18n.number(group.removed.length)} removed`,
			base: t`Present`,
			compare: t`Removed`,
		},
	];
	return (
		<section aria-labelledby={heading} className="border-b">
			<div className="sticky top-0 z-10 flex h-10 items-center justify-between border-b bg-muted px-5">
				<h3
					id={heading}
					className="flex items-center gap-2 text-sm font-semibold"
				>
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
			{group.attributes.map((attribute) => {
				const key = `${token}|${attribute.field}`;
				return (
					<CompareTableRow
						key={key}
						title={attributeTitle(attribute)}
						count={t`${i18n.number(attribute.rows.length)} changed`}
						open={open.has(key)}
						onToggle={() => onToggle(key)}
					>
						{attribute.rows.map((row) => (
							<li key={row.name} className={cn(COMPARE_GRID, "px-5 py-1.5")}>
								<span
									className={cn(
										COMPARE_NAME,
										"truncate ps-10.5 text-foreground-secondary",
									)}
								>
									{row.name}
								</span>
								{(["from", "to"] as const).map((side) => {
									const value = shown(row[side]);
									return (
										<Link
											key={side}
											{...at(versions[side], row.name)}
											aria-label={
												side === "from" ? t`Base ${value}` : t`Compare ${value}`
											}
											className={cn(
												COMPARE_VALUE,
												VALUE_LINK,
												side === "from"
													? cn(COMPARE_BASE, "text-muted-foreground")
													: "text-foreground",
											)}
										>
											{value}
										</Link>
									);
								})}
								<Delta from={row.from} to={row.to} />
							</li>
						))}
					</CompareTableRow>
				);
			})}
			{presence.map(
				({ kind, names, title, count, base, compare }) =>
					names.length > 0 && (
						<CompareTableRow
							key={kind}
							title={title}
							count={count}
							open={open.has(`${token}|${kind}`)}
							onToggle={() => onToggle(`${token}|${kind}`)}
						>
							{names.map((component) => (
								<li key={component} className={cn(COMPARE_GRID, "px-5 py-1.5")}>
									<span
										className={cn(
											COMPARE_NAME,
											"truncate ps-10.5 text-foreground-secondary",
										)}
									>
										{component}
									</span>
									<span
										className={cn(
											COMPARE_VALUE,
											COMPARE_BASE,
											"text-muted-foreground",
										)}
									>
										{base}
									</span>
									<span className={COMPARE_VALUE}>{compare}</span>
								</li>
							))}
						</CompareTableRow>
					),
			)}
		</section>
	);
}

export function CompareTable({
	project,
	name,
	framework,
	comparison,
	current,
}: {
	project: string;
	name: string;
	framework: string;
	comparison: NetworkVersionComparison;
	current: string | undefined;
}) {
	const { t } = useLingui();
	const types = useQuery(getListFrameworkComponentTypesQueryOptions(framework));
	const tokens = Object.keys(comparison.components);
	const descriptions = useQueries({
		queries: tokens.map((token) =>
			getGetFrameworkComponentTypeQueryOptions(framework, token),
		),
	});
	const fieldsOf = (token: string) =>
		descriptions[tokens.indexOf(token)]?.data?.fields;
	const groups = compareGroups(
		comparison.components,
		types.data?.items,
		(token) => fieldsOf(token)?.map((field) => field.name),
	);
	const others = otherChangedSections(comparison);
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
	const toggle = (key: string) =>
		setOpen((shown) => {
			const next = new Set(shown);
			if (!next.delete(key)) next.add(key);
			return next;
		});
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

	// Drawn once the framework has said how to order and label it, so nothing moves.
	if (types.isPending || descriptions.some((read) => read.isPending)) {
		return null;
	}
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
						fieldLabel={(field) =>
							fieldsOf(group.token)?.find((each) => each.name === field)
								?.display_name
						}
						versions={versions}
						open={open}
						onToggle={toggle}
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
