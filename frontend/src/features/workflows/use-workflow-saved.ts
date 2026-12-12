import { create } from "zustand";
import type { PlaceableError } from "@/features/workflows/problems";

const savedKey = (project: string, name: string) =>
	JSON.stringify([project, name]);

/**
 * What the editor's saves answered, in memory only: the number of the version each
 * workflow was last saved as, so the bar says Saved across the remount a create causes,
 * and the errors a refused save gave, by `historyKey`, with the form text they answer.
 */
export const useWorkflowSaved = create<{
	numbers: Record<string, number>;
	refused: Record<string, { text: string; errors: PlaceableError[] }>;
	setNumber: (project: string, name: string, number: number) => void;
	forget: (project: string, name: string) => void;
}>((set) => ({
	numbers: {},
	refused: {},
	setNumber: (project, name, number) =>
		set(({ numbers }) => ({
			numbers: { ...numbers, [savedKey(project, name)]: number },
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
