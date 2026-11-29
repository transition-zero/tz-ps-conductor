import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type {
	ComponentTypeSummary,
	TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useState } from "react";
import { useTypeList } from "@/features/components/use-type-list";
import { type ListedType, typeSections } from "@/features/components/utils";
import { useCustomConstraints } from "@/features/constraints/use-custom-constraints";
import { typeCounts } from "@/features/drafts/draft";
import { useDraftRecord } from "@/features/drafts/use-draft-record";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel } from "@/features/networks/utils";
import { componentTypeLink } from "@/features/shell/tab-links";
import { cn } from "@/lib/utils";
import { ChevronDown, ChevronUp } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

const REVEAL_MS = 1800;

export interface TypeListProps {
	project: string;
	name: string;
	version: string | null;
	type: string;
	declared: readonly ComponentTypeSummary[];
	counts: Readonly<Record<string, number>>;
}

export function TypeList({
	project,
	name,
	version,
	type,
	declared,
	counts,
}: TypeListProps) {
	const { t, i18n } = useLingui();
	const all = useTypeList((state) => state.advanced);
	const toggleAdvanced = useTypeList((state) => state.toggleAdvanced);
	const record = useDraftRecord(project, name, version === null);
	const edits = typeCounts(
		record && {
			baseVersion: record.baseVersion,
			entries: [...record.entries, ...(record.constraints ?? [])],
		},
	);
	const added = new Set(
		record?.entries
			.filter((entry) => entry.op === "create")
			.map((entry) => entry.type),
	);
	const [revealing, setRevealing] = useState(false);
	const [folded, setFolded] = useState<ReadonlySet<TypeSection>>(new Set());
	const custom = useCustomConstraints(project, name, version)?.length;
	const { sections, hides } = typeSections(declared, counts, {
		all,
		shown: type,
		added,
		custom,
	});
	const titles: Record<TypeSection, string> = {
		nodes: t`Nodes`,
		branches: t`Branches`,
		supply_and_demand: t`Supply and demand`,
		storage: t`Storage`,
		technologies: t`Technologies`,
		network: t`Network`,
		other: t`Other`,
	};
	const fold = (slug: TypeSection) =>
		setFolded((was) => {
			const next = new Set(was);
			if (!next.delete(slug)) next.add(slug);
			return next;
		});

	useEffect(() => {
		if (!revealing) return;
		const timer = setTimeout(() => setRevealing(false), REVEAL_MS);
		return () => clearTimeout(timer);
	}, [revealing]);

	const entry = (
		{ token, glyph, count, advanced, children }: ListedType,
		child = false,
	) => {
		const held = edits.get(token);
		const edited = held === undefined ? undefined : i18n.number(held);
		return (
			<li key={token}>
				<Link
					{...componentTypeLink(project, name, version, token)}
					className={cn(
						"flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-foreground-secondary outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-brand-soft aria-[current=page]:text-foreground",
						child && "ps-7",
						revealing &&
							advanced &&
							token !== type &&
							"animate-type-reveal-glow motion-safe:animate-type-reveal motion-safe:overflow-hidden",
					)}
				>
					<ComponentGlyph glyph={glyph} />
					<span className="min-w-0 flex-1 truncate">{typeLabel(token)}</span>
					{edited !== undefined && (
						<span
							title={t`${edited} edited in your draft`}
							className="rounded-full bg-warning/18 px-1.5 text-xs font-medium text-foreground tabular-nums"
						>
							<span aria-hidden>{edited}</span>
							<span className="sr-only">{t`${edited} edited in your draft`}</span>
						</span>
					)}
					<span className="text-xs text-muted-foreground tabular-nums">
						{i18n.number(count)}
					</span>
				</Link>
				{children.length > 0 && (
					<ul className="mt-0.5 flex flex-col gap-0.5">
						{children.map((each) => entry(each, true))}
					</ul>
				)}
			</li>
		);
	};

	return (
		<nav
			aria-label={t`Component types`}
			className="flex w-full shrink-0 flex-col border-y bg-card lg:w-63 lg:rounded-se-lg lg:border-e lg:border-b-0"
		>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col p-2">
					{sections.map(({ slug, types }) => {
						const open = !folded.has(slug);
						return (
							<section
								key={slug}
								className="-mx-2 flex flex-col border-t px-3 py-2.5 first-of-type:border-t-0 first-of-type:pt-1"
							>
								<button
									type="button"
									aria-expanded={open}
									onClick={() => fold(slug)}
									className="flex h-8 items-center justify-between rounded-md px-1 text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
								>
									{titles[slug]}
									<ChevronUp
										aria-hidden
										className={cn(
											"size-3.5 text-muted-foreground motion-safe:transition-transform",
											!open && "rotate-180",
										)}
									/>
								</button>
								{open && (
									<ul className="mt-0.5 flex flex-col gap-0.5">
										{types.map((each) => entry(each))}
									</ul>
								)}
							</section>
						);
					})}
					{hides && (
						<button
							type="button"
							aria-expanded={all}
							onClick={() => {
								toggleAdvanced();
								setRevealing(!all);
							}}
							className="-mx-2 mt-1 flex items-center gap-1.5 border-t px-4 pt-3 pb-1 text-start text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:underline"
						>
							{all ? t`Hide advanced fields` : t`Advanced fields`}
							<ChevronDown
								aria-hidden
								className={cn(
									"size-3.5 motion-safe:transition-transform motion-safe:duration-200",
									all && "rotate-180",
								)}
							/>
						</button>
					)}
				</div>
			</ScrollArea>
		</nav>
	);
}
