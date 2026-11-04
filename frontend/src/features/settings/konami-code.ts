import { type KeyboardEvent, useRef } from "react";

const KONAMI_CODE = [
	"ArrowUp",
	"ArrowUp",
	"ArrowDown",
	"ArrowDown",
	"ArrowLeft",
	"ArrowRight",
	"ArrowLeft",
	"ArrowRight",
	"b",
	"a",
];
const MODIFIER_KEYS = new Set([
	"Shift",
	"Control",
	"Alt",
	"Meta",
	"AltGraph",
	"CapsLock",
]);
// Breaks the sequence, so a shortcut such as the sidebar's Ctrl+B is never its B.
const SHORTCUT = "shortcut";

export function useKonamiCode(onMatch: () => void) {
	const keys = useRef<string[]>([]);
	return (event: KeyboardEvent<HTMLElement>) => {
		const key = sequenceKeyOf(event);
		if (key === undefined) {
			return;
		}
		keys.current = [...keys.current, key].slice(-KONAMI_CODE.length);
		if (isKonamiCode(keys.current)) {
			onMatch();
		}
	};
}

function sequenceKeyOf(event: KeyboardEvent<HTMLElement>): string | undefined {
	if (isTextField(event.target) || MODIFIER_KEYS.has(event.key)) {
		return undefined;
	}
	if (event.ctrlKey || event.metaKey || event.altKey) {
		return SHORTCUT;
	}
	return event.key.length === 1 ? event.key.toLowerCase() : event.key;
}

function isTextField(target: EventTarget): boolean {
	return (
		target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
	);
}

function isKonamiCode(keys: readonly string[]): boolean {
	return (
		keys.length === KONAMI_CODE.length &&
		keys.every((key, index) => key === KONAMI_CODE[index])
	);
}
