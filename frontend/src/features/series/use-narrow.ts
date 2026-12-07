import { type RefObject, useLayoutEffect, useState } from "react";

/** Whether the element is narrower than `below` pixels, as it resizes. */
export function useNarrow(
	element: RefObject<HTMLElement | null>,
	below: number,
): boolean {
	const [narrow, setNarrow] = useState(false);
	useLayoutEffect(() => {
		const bar = element.current;
		if (bar === null) return;
		// jsdom has no layout and measures 0: keep the wide default there.
		const update = () =>
			setNarrow(bar.clientWidth > 0 && bar.clientWidth < below);
		update();
		const watch = new ResizeObserver(update);
		watch.observe(bar);
		return () => watch.disconnect();
	}, [element, below]);
	return narrow;
}
