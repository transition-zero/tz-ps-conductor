import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type {
	ComponentTypeSummary,
	Network,
	TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { networkOverviewQueryOptions } from "@/features/networks/network-overview";
import { typeLabel } from "@/features/networks/utils";
import { isApiNotFound } from "@/lib/errors";

export interface ListedType {
	token: string;
	glyph: string;
	count: number;
	advanced: boolean;
	children: ListedType[];
}

export interface TypeListSection {
	slug: TypeSection;
	types: ListedType[];
}

// Sections by rank, types by rank, each type with a parent straight after it.
function inListOrder(
	declared: readonly ComponentTypeSummary[],
): ComponentTypeSummary[] {
	const byRank = (a: ComponentTypeSummary, b: ComponentTypeSummary) =>
		a.display.section.rank - b.display.section.rank ||
		a.display.rank - b.display.rank;
	const tokens = new Set(declared.map((type) => type.url_token));
	const childOf = (type: ComponentTypeSummary, parent: string) =>
		type.display.parent === parent;
	return [...declared]
		.filter(({ display: { parent } }) => parent === null || !tokens.has(parent))
		.sort(byRank)
		.flatMap((type) => [
			type,
			...declared.filter((each) => childOf(each, type.url_token)).sort(byRank),
		]);
}

function isListed(
	{ url_token, display: { visibility } }: ComponentTypeSummary,
	counts: Readonly<Record<string, number>>,
) {
	return (
		visibility === "always" ||
		(visibility === "when_present" && (counts[url_token] ?? 0) > 0)
	);
}

function listedTokens(
	ordered: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	{ all, shown }: { all: boolean; shown?: string },
): Set<string> {
	const listed = new Set(
		ordered
			.filter(
				(type) => all || type.url_token === shown || isListed(type, counts),
			)
			.map(({ url_token }) => url_token),
	);
	for (const { url_token, display } of ordered) {
		if (listed.has(url_token) && display.parent !== null) {
			listed.add(display.parent);
		}
	}
	return listed;
}

// `shown` is listed whatever its visibility, so the open type is always in the list,
// and a listed standard-type table brings its parent.
export function typeSections(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	{ all, shown }: { all: boolean; shown?: string },
): { sections: TypeListSection[]; hides: boolean } {
	const ordered = inListOrder(declared);
	const listed = listedTokens(ordered, counts, { all, shown });
	const unfolded = listedTokens(ordered, counts, { all: false, shown });
	const entries = new Map<string, ListedType>();
	const sections: TypeListSection[] = [];
	for (const { url_token, display } of ordered) {
		if (!listed.has(url_token)) continue;
		const entry: ListedType = {
			token: url_token,
			glyph: display.glyph,
			count: counts[url_token] ?? 0,
			advanced: !unfolded.has(url_token),
			children: [],
		};
		entries.set(url_token, entry);
		const parent =
			display.parent === null ? undefined : entries.get(display.parent);
		const last = sections.at(-1);
		if (parent) parent.children.push(entry);
		else if (last?.slug === display.section.slug) last.types.push(entry);
		else sections.push({ slug: display.section.slug, types: [entry] });
	}
	return {
		sections,
		hides: ordered.some(({ url_token }) => !unfolded.has(url_token)),
	};
}

export function matchingTypes(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	query: string,
): ListedType[] {
	const words = query.trim().toLowerCase();
	return inListOrder(declared)
		.filter(
			({ url_token }) =>
				url_token.includes(words) ||
				typeLabel(url_token).toLowerCase().includes(words),
		)
		.map(({ url_token, display }) => ({
			token: url_token,
			glyph: display.glyph,
			count: counts[url_token] ?? 0,
			advanced: false,
			children: [],
		}));
}

// The first type the network holds, else the first one listed.
export function firstType(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
): string | undefined {
	const ordered = inListOrder(declared);
	return (
		ordered.find(({ url_token }) => (counts[url_token] ?? 0) > 0) ??
		ordered.find((type) => isListed(type, counts)) ??
		ordered[0]
	)?.url_token;
}

export async function loadComponentTypes(
	queryClient: QueryClient,
	project: string,
	name: string,
	version?: string,
): Promise<{ network: Network; types: ComponentTypeSummary[] }> {
	try {
		const network = await queryClient.query({
			...networkOverviewQueryOptions(project, name, version),
			staleTime: "static",
		});
		const { items } = await queryClient.query({
			...getListFrameworkComponentTypesQueryOptions(network.framework),
			staleTime: "static",
		});
		return { network, types: items };
	} catch (error) {
		if (isApiNotFound(error)) throw notFound();

		throw error;
	}
}
