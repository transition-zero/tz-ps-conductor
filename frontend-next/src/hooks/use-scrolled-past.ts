import { useEffect, useRef, useState } from "react";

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
