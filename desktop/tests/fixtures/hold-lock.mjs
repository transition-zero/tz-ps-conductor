// Run by Electron: takes the single-instance lock in the user data folder it is given, as
// a running app does, and holds it until it is killed or a line arrives on stdin, when it
// quits as an app does.
import { app } from "electron";

app.setPath("userData", process.argv.at(-1));
if (app.requestSingleInstanceLock()) {
	process.stdin.once("data", () => app.quit());
	console.log("holding");
} else {
	console.log("refused");
	app.quit();
}
