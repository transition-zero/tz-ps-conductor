import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type {
	ComponentTypeSummary,
	TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useState } from "react";
import {
	type ListedType,
	matchingTypes,
	typeSections,
} from "@/features/components/utils";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { typeLabel } from "@/features/networks/utils";
import { componentTypeLink } from "@/features/shell/tab-links";
import { cn } from "@/lib/utils";
import { ChevronDown, SearchIcon } from "@/ui/icons";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group";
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
	const [query, setQuery] = useState("");
	const [all, setAll] = useState(false);
	const [revealing, setRevealing] = useState(false);
	const [folded, setFolded] = useState<ReadonlySet<TypeSection>>(new Set());
	const { sections, hides } = typeSections(declared, counts, {
		all,
		shown: type,
	});
	const typed = query.trim();
	const matches = typed === "" ? null : matchingTypes(declared, counts, typed);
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
	) => (
		<li key={token}>
			<Link
				{...componentTypeLink(project, name, version, token)}
				className={cn(
					"flex h-8 items-center gap-2.5 rounded-md px-2 text-sm text-foreground-secondary outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-brand-soft aria-[current=page]:text-foreground",
					child && "ps-7",
					revealing &&
						advanced &&
						token !== type &&
						"motion-safe:animate-type-reveal",
				)}
			>
				<ComponentGlyph glyph={glyph} />
				<span className="min-w-0 flex-1 truncate">{typeLabel(token)}</span>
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

	return (
		<nav
			aria-label={t`Component types`}
			className="flex w-full shrink-0 flex-col border-y bg-card lg:w-57.5 lg:rounded-se-lg lg:border-e lg:border-b-0"
		>
			<div className="px-3 pt-3 pb-2">
				<InputGroup variant="filled" className="h-9 rounded-lg">
					<InputGroupAddon className="ps-3 text-foreground-secondary">
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t`Filter types`}
						aria-label={t`Filter types`}
						className="text-sm"
					/>
				</InputGroup>
			</div>
			<ScrollArea className="min-h-0 flex-1">
				{matches ? (
					matches.length > 0 ? (
						<ul className="flex flex-col gap-0.5 px-3 pb-2">
							{matches.map((each) => entry(each))}
						</ul>
					) : (
						<p className="px-5 py-3 text-sm text-muted-foreground">
							{t`No type matches “${typed}”.`}
						</p>
					)
				) : (
					<div className="flex flex-col pb-2">
						{sections.map(({ slug, types }) => {
							const open = !folded.has(slug);
							return (
								<section
									key={slug}
									className="flex flex-col border-t px-3 py-2.5 first-of-type:border-t-0 first-of-type:pt-1"
								>
									<button
										type="button"
										aria-expanded={open}
										onClick={() => fold(slug)}
										className="flex h-8 items-center justify-between rounded-md px-1 text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
									setAll(!all);
									setRevealing(!all);
								}}
								className="mt-1 flex items-center gap-1.5 border-t px-4 pt-3 pb-1 text-start text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:underline"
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
				)}
			</ScrollArea>
		</nav>
	);
}
