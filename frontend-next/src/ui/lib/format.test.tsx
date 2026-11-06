import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import { useFormat } from "./format";

function Formatted({ value }: { value: number | Date }) {
	const format = useFormat();
	return typeof value === "number" ? format.number(value) : format.date(value);
}

function renderIn(locale: string, value: number | Date) {
	const i18n = setupI18n({ locale, messages: { [locale]: {} } });
	return renderToString(
		<I18nProvider i18n={i18n}>
			<Formatted value={value} />
		</I18nProvider>,
	);
}

test.each([
	["id", "1.234,5"],
	["en-GB", "1,234.5"],
])("a number in %s reads %s", (locale, expected) => {
	// Act
	const html = renderIn(locale, 1234.5);

	// Assert
	expect(html).toBe(expected);
});

test("a date in en-GB reads 26 Sept 2026", () => {
	// Act
	const html = renderIn("en-GB", new Date(2026, 8, 26));

	// Assert
	expect(html).toBe("26 Sept 2026");
});
