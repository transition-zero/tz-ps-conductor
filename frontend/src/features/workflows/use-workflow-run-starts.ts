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

// A new object for each failure, so a read sent before it cannot forget it.
type Kept = { key: string };

const startsKey = (project: string, name: string) =>
	JSON.stringify([project, name]);

/**
 * In memory: the start whose inputs the values dialog asks for, with the refusal of
 * each field and the server's own words when no field carries one, by workflow; and the
 * `Idempotency-Key` of each start the server did not answer, by what it sent, so
 * sending it again names any run the server recorded. A key is forgotten once a read of
 * the workflow's runs sent after that failure succeeds: its answer lists any run the key
 * names, and the server refuses a second live run started under a new key. A workflow
 * asks for values only while its editor is open: `leave` closes the dialog, and an `ask`
 * that lands after it, such as a refused start's, is dropped.
 */
export const useWorkflowRunStarts = create<{
	asking: Record<string, Asking>;
	editing: Record<string, true>;
	keys: Record<string, Kept>;
	enter: (project: string, name: string) => void;
	leave: (project: string, name: string) => void;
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
	keptFor: (project: string, name: string) => [string, Kept][];
	forget: (read: [string, Kept][]) => void;
	forgetWorkflow: (project: string, name: string) => void;
}>((set, get) => ({
	asking: {},
	editing: {},
	keys: {},
	enter: (project, name) =>
		set(({ editing }) => ({
			editing: { ...editing, [startsKey(project, name)]: true },
		})),
	leave: (project, name) =>
		set(({ asking, editing }) => {
			const key = startsKey(project, name);
			const { [key]: _asked, ...restAsking } = asking;
			const { [key]: _edited, ...restEditing } = editing;
			return { asking: restAsking, editing: restEditing };
		}),
	ask: (project, name, request, errors = {}, detail = undefined) =>
		set(({ asking, editing }) =>
			Object.hasOwn(editing, startsKey(project, name))
				? {
						asking: {
							...asking,
							[startsKey(project, name)]: { request, errors, detail },
						},
					}
				: {},
		),
	closeAsking: (project, name) =>
		set(({ asking }) => {
			const { [startsKey(project, name)]: _, ...rest } = asking;
			return { asking: rest };
		}),
	keyFor: (sent) => {
		const { keys } = get();
		return (
			(Object.hasOwn(keys, sent) && keys[sent]?.key) || crypto.randomUUID()
		);
	},
	keep: (sent, key) =>
		set(({ keys }) => ({ keys: { ...keys, [sent]: { key } } })),
	retire: (sent) =>
		set(({ keys }) => {
			const { [sent]: _, ...rest } = keys;
			return { keys: rest };
		}),
	keptFor: (project, name) =>
		Object.entries(get().keys).filter(([sent]) => {
			const [held, heldName] = JSON.parse(sent);
			return held === project && heldName === name;
		}),
	forgetWorkflow: (project, name) =>
		set(({ asking }) => {
			const { [startsKey(project, name)]: _, ...rest } = asking;
			return { asking: rest };
		}),
	forget: (read) => {
		if (read.length === 0) return;
		set(({ keys }) => ({
			keys: Object.fromEntries(
				Object.entries(keys).filter(
					([sent, kept]) =>
						!read.some(([each, was]) => each === sent && was === kept),
				),
			),
		}));
	},
}));

export const askingOf = (
	asking: Record<string, Asking>,
	project: string,
	name: string,
) => {
	const key = startsKey(project, name);
	return Object.hasOwn(asking, key) ? asking[key] : undefined;
};
