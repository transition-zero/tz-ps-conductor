import { useId, useState } from "react";
import { Label } from "#/ui/components/label";
import { Switch } from "#/ui/components/switch";

// Output columns follow the solve: shown when the current version holds one, hidden
// when it holds none. A person's flip holds for the visit to `scope` and ends when
// the solve state changes.
export function useResultsShown(scope: string, solved: boolean) {
	const [flip, setFlip] = useState<
		{ scope: string; solved: boolean; shown: boolean } | undefined
	>();
	const live = flip?.scope === scope && flip.solved === solved;
	if (flip !== undefined && !live) {
		setFlip(undefined);
	}
	const show = (shown: boolean) => setFlip({ scope, solved, shown });
	return [live ? flip.shown : solved, show] as const;
}

export function ResultsSwitch({
	shown,
	onChange,
}: {
	shown: boolean;
	onChange: (shown: boolean) => void;
}) {
	const id = useId();
	return (
		<div className="flex items-center gap-2">
			<Switch id={id} size="sm" checked={shown} onCheckedChange={onChange} />
			<Label htmlFor={id} className="cursor-pointer">
				Results
			</Label>
		</div>
	);
}
