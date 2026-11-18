import { TypeGlyph } from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { renderWithQuery } from "@/test/render";

function drawing(glyph: string) {
	const { container, unmount } = renderWithQuery(
		<ComponentGlyph glyph={glyph} />,
	);
	const svg = container.querySelector("svg");
	const shown = {
		path: svg?.querySelector("path")?.getAttribute("d") ?? null,
		colour: svg?.getAttribute("class")?.match(/fill-type-[\w-]+/)?.[0] ?? null,
	};
	unmount();
	return shown;
}

test("every glyph key draws its own shape in its own colour", () => {
	// Act
	const drawn = Object.values(TypeGlyph).map(drawing);

	// Assert
	expect(drawn.every(({ path }) => path !== null)).toBe(true);
	expect(new Set(drawn.map(({ path }) => path)).size).toBe(drawn.length);
	expect(drawn.map(({ colour }) => colour)).toEqual(
		Object.values(TypeGlyph).map(
			(glyph) => `fill-type-${glyph.replaceAll("_", "-")}`,
		),
	);
});

test.each(["windmill", "constructor", "toString", "__proto__"])(
	"a glyph key the frontend does not know, %s, draws the generic glyph",
	(glyph) => {
		// Act
		const unknown = drawing(glyph);

		// Assert
		expect(unknown).toEqual(drawing("generic"));
	},
);
