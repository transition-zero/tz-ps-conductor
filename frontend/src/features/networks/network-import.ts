import type { QueryClient } from "@tanstack/react-query";
import { getImport } from "@tz-ps-composer/sdk/generated/imports/imports";
import type { NetworkFileFormat } from "@tz-ps-composer/sdk/generated/model/networkFileFormat";
import type { NetworkImport } from "@tz-ps-composer/sdk/generated/model/networkImport";
import { getListNetworksQueryOptions } from "@tz-ps-composer/sdk/generated/networks/networks";
import { importableOf } from "#/features/capabilities/capabilities";
import { nameInUse, nextNewName } from "#/features/forms/names";
import { readProblem } from "#/features/forms/problem";
import type { ImportOutcome } from "#/features/product-tips/events";
import { track } from "#/features/product-tips/track";

export const IMPORT_POLL_MS = 2_000;

const POLL_ATTEMPTS = 3;

// The server's default `http_server.max_import_bytes`. The server counts the bytes
// only as they arrive, so an over-size file would otherwise be sent in full first.
export const MAX_IMPORT_BYTES = 2 ** 30;

declare module "@tanstack/react-router" {
	interface HistoryState {
		imported?: NetworkImport;
	}
}

const DEFAULT_FRAMEWORK = "pypsa";

export const CANNOT_IMPORT = "This server cannot import network files.";

export const FORMATS_NOT_READ =
	"Could not read which files this server imports.";

// Takes every installed format, not only the importable ones, so a file the server will not
// import is named by the format that reads it rather than only refused.
export function fileProblem(
	file: File | undefined,
	formats: readonly NetworkFileFormat[],
): string | undefined {
	const importable = importableOf(formats);
	if (importable.length === 0) {
		return CANNOT_IMPORT;
	}
	if (file === undefined) {
		return `Choose a ${extensionWords(importable)} file`;
	}
	if (formatsOf(file, importable).length === 0) {
		return refusalOf(file, formats, importable);
	}
	return sizeProblem(file);
}

function refusalOf(
	file: File,
	formats: readonly NetworkFileFormat[],
	importable: readonly NetworkFileFormat[],
): string {
	const reads = formatsOf(file, formats)[0];
	return reads === undefined
		? `${file.name} is not a ${extensionWords(importable)} file.`
		: `${file.name} is a ${reads.title} file, which this server cannot import. Upload a ${extensionWords(importable)} file instead.`;
}

export function sizeProblem(file: File): string | undefined {
	return file.size > MAX_IMPORT_BYTES
		? "The file is larger than 1 GiB, the most the server takes."
		: undefined;
}

export function formatsOf(
	file: File,
	formats: readonly NetworkFileFormat[],
): NetworkFileFormat[] {
	const name = file.name.toLowerCase();
	return formats.filter((format) =>
		name.endsWith(format.file_extension.toLowerCase()),
	);
}

export function fileExtensions(
	formats: readonly NetworkFileFormat[],
): string[] {
	return [...new Set(formats.map((format) => format.file_extension))];
}

export function extensionWords(formats: readonly NetworkFileFormat[]): string {
	return fileExtensions(formats).join(" or ");
}

export function preselectFramework(
	frameworks: readonly string[],
): string | undefined {
	const fallback = frameworks.length === 1 ? frameworks[0] : undefined;
	return (
		frameworks.find((name) => name.toLowerCase() === DEFAULT_FRAMEWORK) ??
		fallback
	);
}

export function preselectFormat(
	formats: readonly NetworkFileFormat[],
): string | undefined {
	const fallback = formats.length === 1 ? formats[0] : undefined;
	return (
		formats.find(
			(format) => format.framework.toLowerCase() === DEFAULT_FRAMEWORK,
		) ?? fallback
	)?.format;
}

export async function freshNetworkNames(
	queryClient: QueryClient,
	project: string,
): Promise<string[]> {
	const fresh = await queryClient.fetchQuery({
		...getListNetworksQueryOptions(project),
		staleTime: 0,
	});
	return fresh.items.map((network) => network.name);
}

export function lostImportWords(error: unknown): string {
	return (
		readProblem(error)?.detail ??
		"Could not check on the import. It may still be running."
	);
}

export function refusedUploadWords(error: unknown): string {
	return (
		readProblem(error)?.detail ?? "The server did not take the file. Try again."
	);
}

export function stemName(file: File, names: readonly string[]): string {
	const stem = file.name.replace(/\.[^.]*$/, "");
	return nameInUse(stem, names) === undefined ? stem : nextNewName(stem, names);
}

function isSettled(imported: NetworkImport): boolean {
	return (
		imported.status === "succeeded" ||
		imported.status === "failed" ||
		imported.status === "cancelled"
	);
}

function importOutcome(imported: NetworkImport): ImportOutcome {
	return imported.status === "succeeded" || imported.status === "cancelled"
		? imported.status
		: "failed";
}

async function readImport(id: string): Promise<NetworkImport> {
	for (let attempt = 1; ; attempt += 1) {
		try {
			return await getImport(id);
		} catch (error) {
			if (attempt === POLL_ATTEMPTS) {
				throw error;
			}
			await new Promise((resolve) => setTimeout(resolve, IMPORT_POLL_MS));
		}
	}
}

export async function settleImport(
	accepted: NetworkImport,
): Promise<NetworkImport> {
	let current = accepted;
	while (!isSettled(current)) {
		await new Promise((resolve) => setTimeout(resolve, IMPORT_POLL_MS));
		current = await readImport(current.id);
	}
	track("network_imported", {
		framework: current.framework.toLowerCase(),
		outcome: importOutcome(current),
		...(current.failure_reason != null && { reason: current.failure_reason }),
	});
	return current;
}

export function importFailureWords(imported: NetworkImport): string {
	if (imported.status === "cancelled") {
		return "The import was cancelled.";
	}
	switch (imported.failure_reason) {
		case "network-file-unreadable":
			switch (imported.load_failure_reason) {
				case "unreadable_content":
					return `The file is not a network ${imported.framework} can read.`;
				case "load_failed":
					return `${imported.framework} could not load the file as a network.`;
				case "file_not_found":
				case "permission_denied":
				case "not_a_file":
					return "The server lost the uploaded file before reading it. Try again.";
				default:
					return "The file reads, but holds a network that cannot be modelled here.";
			}
		case "network-exists":
			return `A network named ${imported.name} was made while the import waited.`;
		case "project-not-found":
			return "The project was deleted while the import waited.";
		case "invalid-network-values":
			return "The file holds values a network cannot take.";
		case "dispatch-error":
			return "The server could not start the import. Try again.";
		default:
			return "The import failed. The server log says why.";
	}
}
