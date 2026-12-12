import { onTestFinished, vi } from "vitest";

export function refuseLocalStorageWrites(key: string) {
	const setItem = Storage.prototype.setItem;
	const refused = vi
		.spyOn(Storage.prototype, "setItem")
		.mockImplementation(function (this: Storage, each, value) {
			if (each === key) throw new DOMException("Full.", "QuotaExceededError");
			setItem.call(this, each, value);
		});
	onTestFinished(() => refused.mockRestore());
	return () => refused.mockRestore();
}
