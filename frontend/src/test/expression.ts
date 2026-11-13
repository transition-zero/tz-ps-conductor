import type { Matcher } from "@testing-library/react";

/** Matches the element that holds a whole expression, which highlighting splits into spans. */
export function expressionOf(text: string): Matcher {
	return (_, element) =>
		element?.tagName === "CODE" && element.textContent === text;
}

/** The class and text of each coloured span under `root`, in order. */
export function colouredText(root: Element): [string, string][] {
	return [...root.querySelectorAll("[data-syntax]")].flatMap((span) => {
		const kind = span.getAttribute("data-syntax");
		return kind === null
			? []
			: [[kind, span.textContent ?? ""] as [string, string]];
	});
}
