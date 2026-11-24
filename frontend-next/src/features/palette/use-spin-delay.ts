import { useEffect, useRef, useState } from "react";

const DELAY = 150;
const MINIMUM = 300;

/**
 * Whether to draw a loading state: only once `loading` has lasted 150ms, and then
 * for at least 300ms, so a fast answer never flashes one.
 */
export function useSpinDelay(loading: boolean) {
	const [shown, setShown] = useState(false);
	const since = useRef(0);
	useEffect(() => {
		if (loading && !shown) {
			const timer = setTimeout(() => {
				since.current = performance.now();
				setShown(true);
			}, DELAY);
			return () => clearTimeout(timer);
		}
		if (!loading && shown) {
			const timer = setTimeout(
				() => setShown(false),
				since.current + MINIMUM - performance.now(),
			);
			return () => clearTimeout(timer);
		}
	}, [loading, shown]);
	return shown;
}
