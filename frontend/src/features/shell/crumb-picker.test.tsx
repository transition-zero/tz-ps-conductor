import { useEffect, useState } from "react";
import { expect, test } from "vitest";
import { renderWithQuery, screen, waitFor } from "#/test/render";
import { CrumbText } from "./crumb-picker";

function Loading() {
	const [text, setText] = useState("v-1234");
	useEffect(() => setText("Version 3"), []);
	return <>{text}</>;
}

test("a crumb's title follows its text when a child changes it after mount", async () => {
	// Arrange

	// Act
	renderWithQuery(
		<CrumbText>
			<Loading />
		</CrumbText>,
	);

	// Assert
	await waitFor(() =>
		expect(screen.getByText("Version 3")).toHaveAttribute("title", "Version 3"),
	);
});
