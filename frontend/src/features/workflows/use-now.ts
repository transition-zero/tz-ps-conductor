import { useEffect, useState } from "react";

/** The time, read again each second while `isTicking`. */
export function useNow(isTicking: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!isTicking) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [isTicking]);
	return now;
}
