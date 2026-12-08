import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test } from "vitest";
import type { EditScope } from "@/features/components/use-edit-scope";
import { useRangeWrites } from "@/features/components/use-range-writes";
import { i18n } from "@/i18n";

// The hook reads the names a reference column offers, so it needs a query client. A
// scope with no range open asks for nothing.
const client = new QueryClient({
	defaultOptions: { queries: { retry: false } },
});

const wrapper = ({ children }: { children: ReactNode }) => (
	<I18nProvider i18n={i18n}>
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	</I18nProvider>
);

const scope = (key: string) => ({ key }) as unknown as EditScope;

test("a paste begun in one scope is refused once another has been shown, though the first is back", () => {
	// Arrange
	const { result, rerender } = renderHook(
		({ editing }) =>
			useRangeWrites({
				editing,
				rows: [],
				fields: [],
				series: {},
				draftSeries: {},
				ticked: [],
				shownTicked: [],
				noun: { one: "item", other: "items" },
			}),
		{ wrapper, initialProps: { editing: scope("A") } },
	);
	const begun = result.current?.paste;
	rerender({ editing: scope("B") });
	rerender({ editing: scope("A") });

	// Act
	const refused = begun?.([], 0);

	// Assert
	expect(refused).toBeUndefined();
	expect(result.current?.paste([], 0)).toBeDefined();
});
