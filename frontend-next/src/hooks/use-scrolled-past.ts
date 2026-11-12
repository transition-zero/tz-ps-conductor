import { useEffect, useRef, useState } from "react";

// True while the element under `sentinelRef` is out of the viewport, below it as well as
// above, so put the sentinel where only scrolling past it can hide it.
export function useScrolledPast<T extends Element>() {
	const sentinelRef = useRef<T>(null);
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
