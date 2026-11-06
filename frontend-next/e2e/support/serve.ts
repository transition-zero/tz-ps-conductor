import { spawn } from "node:child_process";
import { startServer } from "./server.ts";

// Playwright's webServer: a fresh backend, and `vite preview` proxying /api to it.
// Arguments pass through to `vite preview`.
const backend = await startServer();
const preview = spawn(
	"pnpm",
	["exec", "vite", "preview", ...process.argv.slice(2)],
	{
		env: { ...process.env, VITE_API_PROXY_TARGET: backend.url },
		stdio: "inherit",
	},
);

const stop = async () => {
	preview.kill("SIGTERM");
	await backend.stop();
	process.exit();
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
preview.once("exit", stop);
