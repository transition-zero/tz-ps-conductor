import { useState } from "react";
import { Toggle } from "#/ui/components/toggle";

const storageKey = (framework: string, type: string) =>
	`composer.results.${framework}/${type}`;

function readShown(key: string): boolean {
	try {
		return localStorage.getItem(key) !== "off";
	} catch {
		return true;
	}
}

// Whether the output columns show, kept for the type apart from which of them are
// ticked, so switching them off forgets nothing.
export function useResultsShown(framework: string, type: string) {
	const key = storageKey(framework, type);
	const [state, setState] = useState(() => ({ key, shown: readShown(key) }));
	let shown = state.shown;
	if (state.key !== key) {
		shown = readShown(key);
		setState({ key, shown });
	}
	const show = (next: boolean) => {
		try {
			if (next) {
				localStorage.removeItem(key);
			} else {
				localStorage.setItem(key, "off");
			}
		} catch {
			// Storage can be full or blocked; the switch then lasts only while this grid
			// shows this type.
		}
		setState({ key, shown: next });
	};
	return [shown, show] as const;
}

export function ResultsSwitch({
	shown,
	onChange,
}: {
	shown: boolean;
	onChange: (shown: boolean) => void;
}) {
	return (
		<Toggle
			variant="outline"
			size="sm"
			pressed={shown}
			onPressedChange={onChange}
		>
			Results
		</Toggle>
	);
}
