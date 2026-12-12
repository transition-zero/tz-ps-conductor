import { create } from "zustand";
import type { PlaceableError } from "@/features/workflows/problems";

const savedKey = (project: string, name: string) =>
	JSON.stringify([project, name]);

/**
 * What the editor's saves answered, in memory only: the number of the version each
 * workflow was last saved as, so the bar says Saved across the remount a create causes;
 * the errors a refused save gave, by `historyKey`, with the revision of the draft they
 * answer; and the newer version a save refused as stale read, with the version its
 * edits were on.
 */
export const useWorkflowSaved = create<{
	numbers: Record<string, number>;
	refused: Record<string, { revision: number; errors: PlaceableError[] }>;
	newer: Record<string, { base: string; read: string }>;
	setNumber: (project: string, name: string, number: number) => void;
	settle: (key: string) => void;
	setNewer: (project: string, name: string, base: string, read: string) => void;
	forget: (project: string, name: string) => void;
}>((set) => ({
	numbers: {},
	refused: {},
	newer: {},
	setNumber: (project, name, number) =>
		set(({ numbers }) => ({
			numbers: { ...numbers, [savedKey(project, name)]: number },
		})),
	settle: (key) =>
		set(({ refused }) => {
			const { [key]: _, ...rest } = refused;
			return { refused: rest };
		}),
	setNewer: (project, name, base, read) =>
		set(({ newer }) => ({
			newer: { ...newer, [savedKey(project, name)]: { base, read } },
		})),
	forget: (project, name) =>
		set(({ numbers }) => {
			const { [savedKey(project, name)]: _, ...rest } = numbers;
			return { numbers: rest };
		}),
}));

export const savedNumberOf = (
	numbers: Record<string, number>,
	project: string,
	name: string,
): number | undefined => {
	const key = savedKey(project, name);
	return Object.hasOwn(numbers, key) ? numbers[key] : undefined;
};

export const newerOf = (
	newer: Record<string, { base: string; read: string }>,
	project: string,
	name: string,
): { base: string; read: string } | undefined => {
	const key = savedKey(project, name);
	return Object.hasOwn(newer, key) ? newer[key] : undefined;
};
