import { File as NodeFile } from "node:buffer";
import { createRequire } from "node:module";
import { afterAll, beforeAll } from "vitest";

const { implForWrapper } = createRequire(import.meta.url)(
	"jsdom/lib/generated/idl/utils.js",
) as { implForWrapper: (blob: Blob) => { _bytes: Uint8Array<ArrayBuffer> } };

// Node's fetch cannot send jsdom's FormData, so a multipart upload never reaches MSW.
// Node's own, taken from a Response since jsdom shadows the global, sends a File from
// `node:buffer`; jsdom's FormData would turn that into "[object File]". It writes
// jsdom's Blob as "[object Blob]", and a Node Blob must not be assigned to the global,
// where Vitest's jsdom layer then misreads it. So a jsdom Blob is converted on append,
// reading its bytes from jsdom's internals as Vitest does.
async function multipartFormData(): Promise<typeof FormData> {
	const NodeFormData = (
		await new Response("", {
			headers: { "content-type": "application/x-www-form-urlencoded" },
		}).formData()
	).constructor as typeof FormData;
	return class extends NodeFormData {
		append(...args: [string, string | Blob, string?]) {
			const [name, value, ...rest] = args;
			if (value instanceof window.Blob) {
				return super.append(
					name,
					new NodeFile(
						[implForWrapper(value)._bytes],
						value instanceof window.File ? value.name : "blob",
						{ type: value.type },
					) as unknown as Blob,
					...rest,
				);
			}
			return super.append(...(args as [string, string]));
		}
	};
}

export function installMultipartFormData() {
	let original: typeof FormData;
	beforeAll(async () => {
		original = globalThis.FormData;
		globalThis.FormData = await multipartFormData();
	});
	afterAll(() => {
		globalThis.FormData = original;
	});
}
