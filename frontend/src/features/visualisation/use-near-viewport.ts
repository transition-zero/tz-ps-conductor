import { useEffect, useState } from "react";

/**
 * A ref for an element, and whether it has yet come within 200px of the viewport; with
 * `release`, whether it is within 200px now, so a card can let go of what it holds.
 */
export function useNearViewport<T extends Element>(release = false) {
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
			{ rootMargin: "200px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [near, node, release]);
	return [setNode, near] as const;
}
