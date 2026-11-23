import { expect, test } from "vitest";
import { installMultipartFormData } from "@/test/multipart-form-data";

installMultipartFormData();

async function sent(append: (form: FormData) => void) {
	const form = new FormData();
	append(form);
	return new Response(form).text();
}

test("a File appended to FormData keeps its name unless the caller gives one", async () => {
	// Arrange
	const file = new window.File(["data"], "network.csv");

	// Act
	const kept = await sent((form) => form.append("file", file));
	const renamed = await sent((form) => form.append("file", file, "other.csv"));

	// Assert
	expect(kept).toContain('filename="network.csv"');
	expect(renamed).toContain('filename="other.csv"');
});

test("a Blob appended to FormData is named blob", async () => {
	// Arrange
	const blob = new window.Blob(["data"]);

	// Act
	const body = await sent((form) => form.append("file", blob));

	// Assert
	expect(body).toContain('filename="blob"');
});
