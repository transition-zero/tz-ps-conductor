import { useEffect, useRef, useState } from "react";

/**
 * Tracks whether the page has scrolled past the element given `sentinelRef`, such as the point where a sticky header sticks.
 * @example const { scrolledPast, sentinelRef } = useScrolledPast();
 */
export function useScrolledPast() {
	const sentinelRef = useRef<HTMLDivElement>(null);
	const [scrolledPast, setScrolledPast] = useState(false);
	useEffect(() => {
		const element = sentinelRef.current;
		if (!element || typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver((entries) =>
			setScrolledPast(!entries[0]?.isIntersecting),
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return { scrolledPast, sentinelRef };
}
