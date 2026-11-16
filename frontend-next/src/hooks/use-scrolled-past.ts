import { useEffect, useState } from "react";

export function useScrolledPast() {
	const [scrolledPast, setScrolledPast] = useState(false);
	useEffect(() => {
		const update = () => setScrolledPast(window.scrollY > 0);
		update();
		window.addEventListener("scroll", update, { passive: true });
		return () => window.removeEventListener("scroll", update);
	}, []);
	return scrolledPast;
}
