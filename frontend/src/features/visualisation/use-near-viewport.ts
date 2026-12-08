import { useEffect, useState } from "react";

/**
 * A ref for an element, and whether it has yet come within `margin` of the viewport;
 * with `release`, whether it is within it now, so a card can let go of what it holds.
 */
export function useNearViewport<T extends Element>(
	release = false,
	margin = "200px",
) {
	const [node, setNode] = useState<T | null>(null);
	const [near, setNear] = useState(
		() => typeof IntersectionObserver === "undefined",
	);
	useEffect(() => {
		if (
			(near && !release) ||
			node === null ||
			typeof IntersectionObserver === "undefined"
		)
			return;
		const observer = new IntersectionObserver(
			(entries) => {
				const seen = entries.some((entry) => entry.isIntersecting);
				if (seen || release) setNear(seen);
			},
			{ rootMargin: margin },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [near, node, release, margin]);
	return [setNode, near] as const;
}
