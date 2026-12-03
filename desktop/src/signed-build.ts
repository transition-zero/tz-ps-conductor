import { readFileSync } from "node:fs";
import path from "node:path";

/** The desktop-build action stamps `signed: true` into the packaged `package.json`
 * only when it signs, which only release.yml and nightly-release.yml ask it to. A push,
 * pull request or local build is signed ad hoc on macOS, and reads as unsigned. */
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
