import { type RefObject, useEffect, useLayoutEffect, useState } from "react";

// Numbered as the design's steps, so the later epics' 2, 3 and 5 slot in between.
// 1: the project crumb becomes its folder icon. 4: the network name truncates.
type Level = 0 | 1 | 4;
const NEXT: Record<Level, Level> = { 0: 1, 1: 4, 4: 4 };

function overflows(row: HTMLElement) {
	return row.scrollWidth > row.clientWidth;
}

// Steps up one level a render until the row fits; `page` changing, or the row
// growing, starts again from 0.
export function useCrumbFit(row: RefObject<HTMLElement | null>, page: string) {
	const [level, setLevel] = useState<Level>(0);
	const [fittedPage, setFittedPage] = useState(page);
	if (page !== fittedPage) {
		setFittedPage(page);
		setLevel(0);
	}

	useLayoutEffect(() => {
		if (row.current && overflows(row.current)) setLevel(NEXT[level]);
	});

	// biome-ignore lint/correctness/useExhaustiveDependencies: a new page renders new crumbs to observe.
	useEffect(() => {
		const element = row.current;
		if (!element) return;
		let width = element.clientWidth;
		const observer = new ResizeObserver(() => {
			const grew = element.clientWidth > width;
			width = element.clientWidth;
			setLevel((current) =>
				grew ? 0 : overflows(element) ? NEXT[current] : current,
			);
		});
		observer.observe(element);
		// A crumb grows after the row is laid out, as its data or the font loads.
		for (const crumb of element.children) observer.observe(crumb);
		return () => observer.disconnect();
	}, [row, page]);

	return level;
}
