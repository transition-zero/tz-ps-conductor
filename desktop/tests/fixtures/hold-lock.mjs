// Run by Electron: takes the single-instance lock in the user data folder it is given, as
// a running app does, and holds it until it is killed, or for the milliseconds given
// after the folder.
import { app } from "electron";

const [folder, releaseAfterMs] = process.argv.slice(2);

app.setPath("userData", folder);
if (app.requestSingleInstanceLock()) {
	console.log("holding");
	if (releaseAfterMs !== undefined) {
		setTimeout(() => app.quit(), Number(releaseAfterMs));
	}
} else {
	console.log("refused");
	app.quit();
}
