import { useSyncExternalStore } from "react";

export const BETA_FEATURES = ["workflows"] as const;

export type BetaFeature = (typeof BETA_FEATURES)[number];

const STORAGE_KEY = "composer.beta";
const ON = "on";
const listeners = new Set<() => void>();

function readBetaMode(): boolean {
	try {
		return localStorage.getItem(STORAGE_KEY) === ON;
	} catch {
		return false;
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	window.addEventListener("storage", listener);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", listener);
	};
}

function notify() {
	for (const listener of listeners) {
		listener();
	}
}

export function turnBetaModeOn(): void {
	try {
		localStorage.setItem(STORAGE_KEY, ON);
	} catch {}
	notify();
}

export function turnBetaModeOff(): void {
	try {
		localStorage.removeItem(STORAGE_KEY);
	} catch {}
	notify();
}

// Not a gate: `beta-gates.test.ts` lets only the Settings dialog read the switch with no name.
export function useIsBetaModeOn(): boolean {
	return useSyncExternalStore(subscribe, readBetaMode);
}

// One switch turns on every feature; the name, unused here, is how
// `beta-gates.test.ts` finds each gate.
export function isBetaOn(_feature: BetaFeature): boolean {
	return readBetaMode();
}

export function useIsBetaOn(_feature: BetaFeature): boolean {
	return useIsBetaModeOn();
}
