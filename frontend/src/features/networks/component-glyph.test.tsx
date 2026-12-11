import { TypeGlyph } from "@tz-ps-conductor/sdk/generated/model";
import { expect, test } from "vitest";
import { ComponentGlyph } from "@/features/networks/component-glyph";
import { renderWithQuery } from "@/test/render";

function drawing(glyph: string) {
	const { container, unmount } = renderWithQuery(
		<ComponentGlyph glyph={glyph} />,
	);
	const svg = container.querySelector("svg");
	const paths = [...(svg?.querySelectorAll("path") ?? [])];
	const shown = {
		path: paths.map((path) => path.getAttribute("d")).join("") || null,
		colours: paths.map(
			(path) =>
				path.getAttribute("class")?.match(/(?:fill|stroke)-(type-[\w-]+)/)?.[1],
		),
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
	expect(
		Object.values(TypeGlyph).filter((glyph, index) => {
			const own = `type-${glyph.replaceAll("_", "-")}`;
			return !drawn[index]?.colours.every(
				(colour) => colour === own || colour?.startsWith(`${own}-`),
			);
		}),
	).toEqual([]);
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
