import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import type {
	ComponentTypeSummary,
	Network,
	TypeSection,
} from "@tz-ps-conductor/sdk/generated/model";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { networkOverviewQueryOptions } from "@/features/networks/network-overview";
import { isApiNotFound } from "@/lib/errors";

export interface ListedType {
	token: string;
	glyph: string;
	count: number;
	child: boolean;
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

// `shown` is listed whatever its visibility, so the open type is always in the list.
export function typeSections(
	declared: readonly ComponentTypeSummary[],
	counts: Readonly<Record<string, number>>,
	{ all, shown }: { all: boolean; shown?: string },
): { sections: TypeListSection[]; hides: boolean } {
	const ordered = inListOrder(declared);
	const listed = ordered.filter(
		(type) => all || type.url_token === shown || isListed(type, counts),
	);
	const sections: TypeListSection[] = [];
	for (const { url_token, display } of listed) {
		const entry = {
			token: url_token,
			glyph: display.glyph,
			count: counts[url_token] ?? 0,
			child: display.parent !== null,
		};
		const last = sections.at(-1);
		if (last?.slug === display.section.slug) last.types.push(entry);
		else sections.push({ slug: display.section.slug, types: [entry] });
	}
	return {
		sections,
		hides: ordered.some((type) => !isListed(type, counts)),
	};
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

// What a Components route cannot draw without: the network, at `version` when given,
// and its framework's types.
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
