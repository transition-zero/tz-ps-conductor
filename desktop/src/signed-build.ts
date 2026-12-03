import { readFileSync } from "node:fs";
import path from "node:path";

/** True only when the desktop-build action stamped `signed: true`, which it does only
 * when it signs. Pass `app.getAppPath()`. */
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
