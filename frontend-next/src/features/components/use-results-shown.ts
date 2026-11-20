import { useState } from "react";

// Shown when the version holds a solve, hidden when it holds none. A person's flip
// holds while `scope` and the solve state stay as they were.
export function useResultsShown(scope: string, solved: boolean) {
	const [flip, setFlip] = useState<{
		scope: string;
		solved: boolean;
		shown: boolean;
	}>();
	const live = flip?.scope === scope && flip.solved === solved;
	if (flip !== undefined && !live) setFlip(undefined);
	const show = (shown: boolean) => setFlip({ scope, solved, shown });
	return [live ? flip.shown : solved, show] as const;
}
