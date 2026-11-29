import { useState } from "react";

// Shown when the version holds a solve, hidden when it holds none. A person's flip
// holds while the solve state stays as it was.
export function useResultsShown(solved: boolean) {
	const [flip, setFlip] = useState<{ solved: boolean; shown: boolean }>();
	const live = flip?.solved === solved;
	if (flip !== undefined && !live) setFlip(undefined);
	const show = (shown: boolean) => setFlip({ solved, shown });
	return [live ? flip.shown : solved, show] as const;
}
