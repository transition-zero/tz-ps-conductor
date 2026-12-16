import { readFileSync } from "node:fs";
import path from "node:path";

/** Pass `app.getAppPath()`, which is inside the asar in a packaged app. */
export function isSignedBuild(appPath: string): boolean {
	try {
		const { signed } = JSON.parse(
			readFileSync(path.join(appPath, "package.json"), "utf8"),
		) as { signed?: unknown };
		return signed === true;
	} catch {
		return false;
	}
}
