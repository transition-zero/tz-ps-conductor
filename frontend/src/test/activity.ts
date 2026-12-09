/** Whether a request is the activity tray's read of the newest runs, which every page makes. */
export function isActivityRead(request: Request) {
	const asked = new URL(request.url).searchParams;
	return asked.get("limit") === "200" && !asked.has("network");
}
