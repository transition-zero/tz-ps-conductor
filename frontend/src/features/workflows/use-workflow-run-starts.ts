import { create } from "zustand";

export type RunRequest = {
	upTo?: string;
	from?: { runId: string; stepKey: string };
	askValues?: boolean;
	values?: Record<string, unknown>;
};

type Asking = {
	request: RunRequest;
	errors: Record<string, string>;
	detail: string | undefined;
};

const startsKey = (project: string, name: string) =>
	JSON.stringify([project, name]);

/**
 * In memory: the start whose inputs the values dialog asks for, with the refusal of
 * each field and the server's own words when no field carries one, by workflow; and the `Idempotency-Key` of each start the server did not
 * answer, by what it sent, so sending it again names the same run. A workflow's keys
 * are forgotten once its runs are read after a start, or a run of it is seen ending,
 * since sending one again would name that run, not start a new one.
 */
export const useWorkflowRunStarts = create<{
	asking: Record<string, Asking>;
	keys: Record<string, string>;
	ask: (
		project: string,
		name: string,
		request: RunRequest,
		errors?: Record<string, string>,
		detail?: string,
	) => void;
	closeAsking: (project: string, name: string) => void;
	keyFor: (sent: string) => string;
	keep: (sent: string, key: string) => void;
	retire: (sent: string) => void;
	forget: (project: string, name: string) => void;
}>((set, get) => ({
	asking: {},
	keys: {},
	ask: (project, name, request, errors = {}, detail = undefined) =>
		set(({ asking }) => ({
			asking: {
				...asking,
				[startsKey(project, name)]: { request, errors, detail },
			},
		})),
	closeAsking: (project, name) =>
		set(({ asking }) => {
			const { [startsKey(project, name)]: _, ...rest } = asking;
			return { asking: rest };
		}),
	keyFor: (sent) => {
		const { keys } = get();
		return (Object.hasOwn(keys, sent) && keys[sent]) || crypto.randomUUID();
	},
	keep: (sent, key) => set(({ keys }) => ({ keys: { ...keys, [sent]: key } })),
	retire: (sent) =>
		set(({ keys }) => {
			const { [sent]: _, ...rest } = keys;
			return { keys: rest };
		}),
	forget: (project, name) =>
		set(({ keys }) => ({
			keys: Object.fromEntries(
				Object.entries(keys).filter(([sent]) => {
					const [held, heldName] = JSON.parse(sent);
					return held !== project || heldName !== name;
				}),
			),
		})),
}));

export const askingOf = (
	asking: Record<string, Asking>,
	project: string,
	name: string,
) => {
	const key = startsKey(project, name);
	return Object.hasOwn(asking, key) ? asking[key] : undefined;
};
