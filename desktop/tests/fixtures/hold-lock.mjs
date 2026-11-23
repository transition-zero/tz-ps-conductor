// Run by Electron: takes the single-instance lock in the user data folder it is given, as
// a running app does, and holds it until it is killed or the release file appears, when it
// quits as an app does. A file, not stdin: a Windows GUI app's stdin is not the pipe.
import { existsSync } from "node:fs";
import { app } from "electron";

const [userData, release] = process.argv.slice(-2);
app.setPath("userData", userData);
if (app.requestSingleInstanceLock()) {
	setInterval(() => {
		if (existsSync(release)) {
			app.quit();
		}
	}, 50);
	console.log("holding");
} else {
	console.log("refused");
	app.quit();
}
