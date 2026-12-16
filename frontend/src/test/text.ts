/**
 * Matches the innermost element whose whole text is `text`, though its children split
 * it: `getByText` alone reads only an element's own text nodes.
 *
 * @example
 * panel.getByText(wholeText("p_max_pu · p.u. · 3 hourly steps"));
 */
export const wholeText =
	(text: string) =>
	(_: string, element: Element | null): boolean =>
		element?.textContent === text &&
		Array.from(element.children).every((child) => child.textContent !== text);
