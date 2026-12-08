import { useEffect, useState } from "react";
import {
	estimateText,
	type MeasureText,
	measureTextIn,
} from "@/components/chart/renderer-tanstack-definitions";

/**
 * Measures text in the font of the element given to the returned setter, again once a
 * web font loads, as TanStack measures its labels again.
 */
export function useMeasureText() {
	const [node, setNode] = useState<HTMLElement | null>(null);
	const [measure, setMeasure] = useState<MeasureText>(() => estimateText);
	useEffect(() => {
		if (!node) return;
		const again = () => setMeasure(() => measureTextIn(node));
		again();
		// jsdom has no FontFaceSet.
		const fonts = node.ownerDocument.fonts as FontFaceSet | undefined;
		fonts?.addEventListener("loadingdone", again);
		return () => fonts?.removeEventListener("loadingdone", again);
	}, [node]);
	return [measure, setNode] as const;
}
