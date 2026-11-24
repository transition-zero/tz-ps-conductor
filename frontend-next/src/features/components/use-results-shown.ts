import { useState } from "react";

export function useResultsShown(solved: boolean) {
	const [flip, setFlip] = useState<{ solved: boolean; shown: boolean }>();
	const live = flip?.solved === solved;
	if (flip !== undefined && !live) setFlip(undefined);
	const show = (shown: boolean) => setFlip({ solved, shown });
	return [live ? flip.shown : solved, show] as const;
}
