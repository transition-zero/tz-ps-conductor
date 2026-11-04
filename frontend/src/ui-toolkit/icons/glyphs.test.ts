import type { ComponentProps } from "react";
import { expectTypeOf, test } from "vitest";
import type * as glyphs from "./glyphs";
import type { SunIcon } from "./index";

test("each glyph takes exactly a Lucide icon's props", () => {
	// Assert
	expectTypeOf<
		ComponentProps<(typeof glyphs)[keyof typeof glyphs]>
	>().toEqualTypeOf<ComponentProps<typeof SunIcon>>();
});
