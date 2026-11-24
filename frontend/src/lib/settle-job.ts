const POLL_MS = 2_000;

const READ_ATTEMPTS = 3;

interface Job {
	id: string;
	status: string;
}

export async function settleJob<TJob extends Job>(
	accepted: TJob,
	read: (id: string) => Promise<TJob>,
): Promise<TJob> {
	let current = accepted;
	while (!isSettled(current)) {
		await wait(POLL_MS);
		current = await readWithRetries(current.id, read);
	}
	return current;
}

function isSettled(job: Job): boolean {
	return (
		job.status === "succeeded" ||
		job.status === "failed" ||
		job.status === "cancelled"
	);
}

async function readWithRetries<TJob extends Job>(
	id: string,
	read: (id: string) => Promise<TJob>,
): Promise<TJob> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await read(id);
		} catch (error) {
			if (attempt === READ_ATTEMPTS) {
				throw error;
			}
			await wait(POLL_MS);
		}
	}
}

function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
