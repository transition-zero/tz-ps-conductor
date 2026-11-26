import { useEffect, useRef, useState } from "react";

const DELAY = 150;
const MINIMUM = 300;

/**
 * Whether to draw a loading state: only once `loading` has lasted 150ms while
 * `ready`, and then for at least 300ms, so a fast answer never flashes one. Once
 * drawn it stays while `loading`, whatever `ready` does.
 */
export function useSpinDelay(loading: boolean, ready = true) {
	const [shown, setShown] = useState(false);
	const since = useRef(0);
	useEffect(() => {
		if (loading && ready && !shown) {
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
	}, [loading, ready, shown]);
	return shown;
}
