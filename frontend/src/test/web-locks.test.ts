import { expect, test } from "vitest";
import {
	anotherTab,
	holdLockRequests,
	holdStolenNotices,
	resetWebLocks,
	withoutWebLocks,
} from "@/test/web-locks";

const NAME = "conductor.draft/p/n";

const held = () => {
	let release = () => {};
	const holding = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { holding, release };
};

const holders = async () =>
	((await navigator.locks.query()).held ?? []).map((each) => each.clientId);

test("a lock another tab holds is not available here", async () => {
	// Arrange
	const other = anotherTab();
	const { holding } = held();
	void other.locks.request(NAME, () => holding);

	// Act
	const lock = await navigator.locks.request(
		NAME,
		{ ifAvailable: true },
		(granted) => granted,
	);

	// Assert
	expect(lock).toBeNull();
	expect(await holders()).toEqual([other.id]);
});

test("a steal takes the lock and breaks the holder's request", async () => {
	// Arrange
	const other = anotherTab();
	const { holding } = held();
	const theirs = other.locks.request(NAME, () => holding);

	// Act
	const granted = new Promise((resolve) => {
		void navigator.locks.request(NAME, { steal: true }, (lock) => {
			resolve(lock?.name);
			return held().holding;
		});
	});

	// Assert
	await expect(theirs).rejects.toMatchObject({ name: "AbortError" });
	expect(await granted).toBe(NAME);
	expect(await holders()).not.toContain(other.id);
});

test("a stolen holder hears of it only once the notices are released", async () => {
	// Arrange
	const other = anotherTab();
	const release = holdStolenNotices();
	let broken = false;
	void navigator.locks
		.request(NAME, () => held().holding)
		.catch(() => {
			broken = true;
		});
	await Promise.resolve();

	// Act
	await other.locks.request(NAME, { steal: true }, () => undefined);
	await new Promise((resolve) => setTimeout(resolve));
	const before = broken;
	release();
	await new Promise((resolve) => setTimeout(resolve));

	// Assert
	expect(before).toBe(false);
	expect(broken).toBe(true);
});

test("a queued request is granted once the holder releases", async () => {
	// Arrange
	const other = anotherTab();
	const { holding, release } = held();
	void other.locks.request(NAME, () => holding);
	const waited = navigator.locks.request(NAME, (lock) => lock?.name);

	// Act
	release();

	// Assert
	expect(await waited).toBe(NAME);
});

test("closing a tab frees its locks for the next in the queue", async () => {
	// Arrange
	const other = anotherTab();
	void other.locks.request(NAME, () => held().holding);
	const waited = navigator.locks.request(NAME, (lock) => lock?.name);

	// Act
	other.close();

	// Assert
	expect(await waited).toBe(NAME);
});

test("an aborted request leaves the queue", async () => {
	// Arrange
	const other = anotherTab();
	const { holding, release } = held();
	void other.locks.request(NAME, () => holding);
	const controller = new AbortController();
	const waited = navigator.locks.request(
		NAME,
		{ signal: controller.signal },
		() => "granted",
	);

	// Act
	controller.abort();
	release();

	// Assert
	await expect(waited).rejects.toMatchObject({ name: "AbortError" });
	expect((await navigator.locks.query()).pending).toEqual([]);
});

test("a steal with a signal or with ifAvailable is not supported", async () => {
	// Act
	const signalled = navigator.locks.request(
		NAME,
		{ steal: true, signal: new AbortController().signal },
		() => undefined,
	);
	const tried = navigator.locks.request(
		NAME,
		{ steal: true, ifAvailable: true },
		() => undefined,
	);

	// Assert
	await expect(signalled).rejects.toMatchObject({ name: "NotSupportedError" });
	await expect(tried).rejects.toMatchObject({ name: "NotSupportedError" });
});

test("without Web Locks the navigator has no lock manager", () => {
	// Act
	const restore = withoutWebLocks();
	const missing = "locks" in navigator;
	restore();

	// Assert
	expect(missing).toBe(false);
	expect(navigator.locks).toBeDefined();
});

test("a held request is taken up only once released", async () => {
	// Arrange
	const release = holdLockRequests();
	let granted = false;
	const asked = navigator.locks.request(NAME, () => {
		granted = true;
	});
	await new Promise((resolve) => setTimeout(resolve));
	const before = granted;

	// Act
	release();
	await asked;

	// Assert
	expect(before).toBe(false);
	expect(granted).toBe(true);
});

test("a held request aborted before its release is rejected, and never granted", async () => {
	// Arrange
	const release = holdLockRequests();
	const controller = new AbortController();
	let granted = false;
	const asked = navigator.locks.request(
		NAME,
		{ signal: controller.signal },
		() => {
			granted = true;
		},
	);

	// Act
	controller.abort();
	release();

	// Assert
	await expect(asked).rejects.toMatchObject({ name: "AbortError" });
	expect(granted).toBe(false);
	expect(await holders()).toEqual([]);
});

test("a hold from before a reset submits nothing once released", async () => {
	// Arrange
	const release = holdLockRequests();
	let granted = false;
	void navigator.locks.request(NAME, () => {
		granted = true;
	});
	resetWebLocks();

	// Act
	release();
	await new Promise((resolve) => setTimeout(resolve));

	// Assert
	expect(granted).toBe(false);
	expect(await holders()).toEqual([]);
});

test("a free lock's grant made before a reset is not delivered after it", async () => {
	// Arrange
	let granted = false;
	void navigator.locks.request(NAME, () => {
		granted = true;
	});

	// Act
	resetWebLocks();
	await new Promise((resolve) => setTimeout(resolve));

	// Assert
	expect(granted).toBe(false);
});

test("a free lock's request aborted before its grant is delivered is rejected, and frees the lock", async () => {
	// Arrange
	const controller = new AbortController();
	let granted = false;
	const waited = navigator.locks.request(
		NAME,
		{ signal: controller.signal },
		() => {
			granted = true;
		},
	);

	// Act
	controller.abort();

	// Assert
	await expect(waited).rejects.toMatchObject({ name: "AbortError" });
	expect(granted).toBe(false);
	expect(await holders()).toEqual([]);
});

test("a held request from a tab closed before its release is never granted", async () => {
	// Arrange
	const release = holdLockRequests();
	const other = anotherTab();
	let granted = false;
	void other.locks.request(NAME, () => {
		granted = true;
		return held().holding;
	});
	other.close();

	// Act
	release();
	await new Promise((resolve) => setTimeout(resolve));

	// Assert
	expect(granted).toBe(false);
	expect(await holders()).toEqual([]);
});
