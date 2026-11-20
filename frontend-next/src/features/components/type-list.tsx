import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type {
	ComponentTypeSummary,
	TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import { useState } from "react";
import { typeSections } from "@/features/components/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel } from "@/features/networks/utils";
import { componentTypeLink } from "@/features/shell/tab-links";
import { cn } from "@/lib/utils";
import { ChevronDown } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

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
	const [all, setAll] = useState(false);
	const [folded, setFolded] = useState<ReadonlySet<TypeSection>>(new Set());
	const { sections, hides } = typeSections(declared, counts, {
		all,
		shown: type,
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

	return (
		<nav
			aria-label={t`Component types`}
			className="flex w-full shrink-0 flex-col border-b bg-card lg:w-57.5 lg:border-e lg:border-b-0"
		>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col py-1.5">
					{sections.map(({ slug, types }) => {
						const open = !folded.has(slug);
						return (
							<section
								key={slug}
								className="flex flex-col border-b px-3 py-2.5"
							>
								<button
									type="button"
									aria-expanded={open}
									onClick={() => fold(slug)}
									className="flex h-7 items-center justify-between rounded-md px-1 text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
								>
									{titles[slug]}
									<ChevronDown
										aria-hidden
										className={cn(
											"size-3.5 text-muted-foreground motion-safe:transition-transform",
											open && "rotate-180",
										)}
									/>
								</button>
								{open && (
									<ul className="mt-1 flex flex-col gap-0.5">
										{types.map(({ token, glyph, count, child }) => (
											<li key={token}>
												<Link
													{...componentTypeLink(project, name, version, token)}
													data-child={child ? "" : undefined}
													className={cn(
														"flex h-8.5 items-center gap-2.5 rounded-md px-1 text-sm text-foreground-secondary outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-brand-soft aria-[current=page]:text-foreground",
														child && "ps-6",
													)}
												>
													<ComponentGlyph glyph={glyph} />
													<span className="min-w-0 flex-1 truncate">
														{typeLabel(token)}
													</span>
													<span className="text-xs text-muted-foreground tabular-nums">
														{i18n.number(count)}
													</span>
												</Link>
											</li>
										))}
									</ul>
								)}
							</section>
						);
					})}
					{hides && (
						<button
							type="button"
							aria-expanded={all}
							onClick={() => setAll((shown) => !shown)}
							className="mx-3 mt-3 flex h-7 items-center gap-1 self-start rounded-md px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
						>
							{t`Advanced fields`}
							<ChevronDown
								aria-hidden
								className={cn(
									"size-3.5 motion-safe:transition-transform",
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
