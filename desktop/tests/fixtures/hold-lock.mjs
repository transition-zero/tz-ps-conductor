// Run by Electron: takes the single-instance lock in the user data folder it is given, as
// a running app does, and holds it until it is killed.
import { app } from "electron";

app.setPath("userData", process.argv.at(-1));
if (app.requestSingleInstanceLock()) {
	console.log("holding");
} else {
	console.log("refused");
	app.quit();
}
