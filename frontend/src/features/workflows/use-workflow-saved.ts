import { create } from "zustand";
import type { PlaceableError } from "@/features/workflows/problems";

type Handover = "moving" | "moved";

interface SavedVersion {
	id: string;
	number: number;
}

const savedKey = (project: string, name: string) =>
	JSON.stringify([project, name]);

/**
 * What the editor's saves answered, in memory only: the version each workflow was last
 * saved as, so the bar says Saved until the editor is left;
 * the errors a refused save gave, by `historyKey`, with the revision of the draft they
 * answer; the newer version a save refused as stale read, with the version its
 * edits were on; and each create of a draft, `moving` until `markSaved` has moved the
 * edits made meanwhile, then `moved` while the draft's editor waits to open the stored
 * workflow.
 */
export const useWorkflowSaved = create<{
	saved: Record<string, SavedVersion>;
	refused: Record<string, { revision: number; errors: PlaceableError[] }>;
	newer: Record<string, { base: string; read: string }>;
	handovers: Record<string, Handover>;
	setSaved: (project: string, name: string, version: SavedVersion) => void;
	settle: (key: string) => void;
	setNewer: (project: string, name: string, base: string, read: string) => void;
	forget: (project: string, name: string) => void;
	// `moved` replaces only a `moving`, so a handover ended meanwhile stays ended.
	handOver: (project: string, name: string, phase: Handover) => void;
	endHandover: (project: string, name: string) => void;
	forgetWorkflow: (project: string, name: string) => void;
}>((set) => ({
	saved: {},
	refused: {},
	newer: {},
	handovers: {},
	setSaved: (project, name, version) =>
		set(({ saved }) => ({
			saved: { ...saved, [savedKey(project, name)]: version },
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
		set(({ saved }) => {
			const { [savedKey(project, name)]: _, ...rest } = saved;
			return { saved: rest };
		}),
	handOver: (project, name, phase) =>
		set(({ handovers }) => {
			const key = savedKey(project, name);
			if (phase === "moved" && !Object.hasOwn(handovers, key)) return {};
			return { handovers: { ...handovers, [key]: phase } };
		}),
	endHandover: (project, name) =>
		set(({ handovers }) => {
			const { [savedKey(project, name)]: _, ...rest } = handovers;
			return { handovers: rest };
		}),
	forgetWorkflow: (project, name) =>
		set(({ saved, refused, newer, handovers }) => {
			const key = savedKey(project, name);
			const others = <T>(record: Record<string, T>) =>
				Object.fromEntries(
					Object.entries(record).filter(([each]) => {
						const [held, heldName] = JSON.parse(each) as string[];
						return held !== project || heldName !== name;
					}),
				);
			const { [key]: _saved, ...keptSaved } = saved;
			const { [key]: _newer, ...keptNewer } = newer;
			const { [key]: _handover, ...keptHandovers } = handovers;
			return {
				saved: keptSaved,
				refused: others(refused),
				newer: keptNewer,
				handovers: keptHandovers,
			};
		}),
}));

export const handoverOf = (
	handovers: Record<string, Handover>,
	project: string,
	name: string,
): Handover | undefined => {
	const key = savedKey(project, name);
	return Object.hasOwn(handovers, key) ? handovers[key] : undefined;
};

export const savedOf = (
	saved: Record<string, SavedVersion>,
	project: string,
	name: string,
): SavedVersion | undefined => {
	const key = savedKey(project, name);
	return Object.hasOwn(saved, key) ? saved[key] : undefined;
};

export const newerOf = (
	newer: Record<string, { base: string; read: string }>,
	project: string,
	name: string,
): { base: string; read: string } | undefined => {
	const key = savedKey(project, name);
	return Object.hasOwn(newer, key) ? newer[key] : undefined;
};
