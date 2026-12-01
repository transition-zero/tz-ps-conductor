import { useEffect, useState } from "react";

/** A ref for an element, and whether it has yet come within 200px of the viewport. */
export function useNearViewport<T extends Element>() {
	const [node, setNode] = useState<T | null>(null);
	const [near, setNear] = useState(
		() => typeof IntersectionObserver === "undefined",
	);
	useEffect(() => {
		if (near || node === null) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setNear(true);
			},
			{ rootMargin: "200px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [near, node]);
	return [setNode, near] as const;
}
