import { I18nProvider } from "@lingui/react";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test } from "vitest";
import type { EditScope } from "@/features/components/use-edit-scope";
import { useRangeWrites } from "@/features/components/use-range-writes";
import { i18n } from "@/i18n";

const wrapper = ({ children }: { children: ReactNode }) => (
	<I18nProvider i18n={i18n}>{children}</I18nProvider>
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
