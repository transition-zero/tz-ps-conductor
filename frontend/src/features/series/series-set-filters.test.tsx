import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, fireEvent, renderWithQuery, screen } from "#/test/render";
import type { SeriesSetSearch } from "./series-set";
import { SeriesSetFilters } from "./series-set-filters";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function Page({
	commitAfter,
	onSend,
}: {
	commitAfter: number;
	onSend: (name: string | undefined) => void;
}) {
	const [search, setSearch] = useState<SeriesSetSearch>({});
	const [renders, setRenders] = useState(0);
	return (
		<>
			<button type="button" onClick={() => setRenders(renders + 1)}>
				Render
			</button>
			<SeriesSetFilters
				noun="generators"
				filters={[]}
				search={search}
				matched={0}
				total={0}
				onChange={(change) => {
					onSend(change.name);
					setTimeout(
						() => setSearch((now) => ({ ...now, ...change })),
						commitAfter,
					);
				}}
			/>
		</>
	);
}

function setup(commitAfter = 0) {
	const sent: (string | undefined)[] = [];
	renderWithQuery(
		<Page commitAfter={commitAfter} onSend={(name) => sent.push(name)} />,
	);
	return {
		sent,
		type: (text: string) =>
			fireEvent.change(screen.getByLabelText("Name"), {
				target: { value: text },
			}),
		input: screen.getByLabelText("Name"),
	};
}

test("typing while an earlier search is still being committed keeps every character", async () => {
	// Arrange
	const { type, input, sent } = setup(100);

	// Act
	type("ab");
	await act(() => vi.advanceTimersByTimeAsync(250));
	type("abc");
	await act(() => vi.advanceTimersByTimeAsync(100));

	// Assert
	expect(sent).toEqual(["ab"]);
	expect(input).toHaveValue("abc");
	await act(() => vi.advanceTimersByTimeAsync(250));
	expect(sent).toEqual(["ab", "abc"]);
	expect(input).toHaveValue("abc");
});

test("a render of the page does not restart the wait before the search is sent", async () => {
	// Arrange
	const { type, sent } = setup();
	type("a");

	// Act
	await act(() => vi.advanceTimersByTimeAsync(200));
	fireEvent.click(screen.getByRole("button", { name: "Render" }));
	await act(() => vi.advanceTimersByTimeAsync(100));

	// Assert
	expect(sent).toEqual(["a"]);
});
