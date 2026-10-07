import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "#/ui/components/empty";

export interface CompareSearch {
	from: string;
	to: string;
}

export function readCompareSearch(
	search: Record<string, unknown>,
): CompareSearch {
	return {
		from: typeof search.from === "string" ? search.from : "",
		to: typeof search.to === "string" ? search.to : "",
	};
}

export function ComparePlaceholder({ from, to }: CompareSearch) {
	return (
		<Empty>
			<EmptyHeader>
				<EmptyTitle>Comparison coming</EmptyTitle>
				<EmptyDescription>
					{from} → {to}
				</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}
