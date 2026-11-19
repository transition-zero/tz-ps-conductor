const OLD = "composer.";
const NEW = "conductor.";
// Not `composer.draft.`: the drafts store reads that under its old name to move an
// older draft into IndexedDB.
const RENAMED = [`${OLD}columns.`, `${OLD}costs.`];

// A value already under the new key is newer, and is kept.
export function renameStorage(): void {
	try {
		const keys = Array.from({ length: localStorage.length }, (_, index) =>
			localStorage.key(index),
		);
		for (const key of keys) {
			if (key === null || !RENAMED.some((prefix) => key.startsWith(prefix))) {
				continue;
			}
			const value = localStorage.getItem(key);
			const renamed = NEW + key.slice(OLD.length);
			if (value !== null && localStorage.getItem(renamed) === null) {
				localStorage.setItem(renamed, value);
			}
			localStorage.removeItem(key);
		}
	} catch {
		// Full or blocked storage keeps the old keys not yet copied, for the next load.
	}
}
