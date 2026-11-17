import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TimeAxisFields } from "@/features/networks/time-axis/time-axis-fields";
import {
	defaultTimeAxis,
	type TimeAxisValue,
	timeAxisTimesteps,
} from "@/features/networks/time-axis/utils";
import {
	fireEvent,
	renderWithQuery,
	screen,
	userEvent,
	within,
} from "@/test/render";

let latest: TimeAxisValue;
let validity: boolean[];

function Harness({ initial }: { initial?: Partial<TimeAxisValue> }) {
	const [value, setValue] = useState({ ...defaultTimeAxis(), ...initial });
	latest = value;
	return (
		<TimeAxisFields
			value={value}
			onChange={setValue}
			onValidityChange={(isValid) => validity.push(isValid)}
		/>
	);
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-11-13T12:00:00Z"));
	validity = [];
});

afterEach(() => {
	vi.useRealTimers();
});

async function pick(
	user: ReturnType<typeof userEvent.setup>,
	name: string,
	option: string,
) {
	await user.click(screen.getByRole("combobox", { name }));
	await user.click(await screen.findByRole("option", { name: option }));
}

async function define(user: ReturnType<typeof userEvent.setup>) {
	await user.click(screen.getByRole("button", { name: "Define" }));
}

test("starts on None and says a time axis can be added later", () => {
	// Arrange
	renderWithQuery(<Harness />);

	// Act
	const none = screen.getByRole("button", { name: "None" });

	// Assert
	expect(none).toHaveAttribute("aria-pressed", "true");
	expect(
		screen.getByText("No time axis for now. You can add one later."),
	).toBeInTheDocument();
	expect(validity.at(-1)).toBe(true);
	expect(timeAxisTimesteps(latest)).toBeUndefined();
});

test("Upload CSV is shown but cannot be chosen yet", () => {
	// Arrange
	renderWithQuery(<Harness />);

	// Act
	const csv = screen.getByRole("button", { name: "Upload CSV" });

	// Assert
	expect(csv).toBeDisabled();
});

test("Define starts on next year for one year, hourly, and summarises it", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await define(user);

	// Assert
	expect(screen.getByLabelText("Starts")).toHaveValue("2027-01-01T00:00");
	expect(screen.getByRole("textbox", { name: "Length" })).toHaveValue("1");
	expect(
		screen.getByRole("combobox", { name: "Length unit" }),
	).toHaveTextContent(/^year(?!s)/);
	expect(screen.getByRole("combobox", { name: "Step" })).toHaveTextContent(
		"Hourly",
	);
	expect(screen.getByRole("status")).toHaveTextContent(
		"8,760 steps · 2027-01-01 00:00 to 2027-12-31 23:00",
	);
	expect(validity.at(-1)).toBe(true);
});

test("hourly for 2027 yields 8,760 labels from 2027-01-01 00:00 to 2027-12-31 23:00", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness />);

	// Act
	await define(user);

	// Assert
	const labels = timeAxisTimesteps(latest);
	expect(labels).toHaveLength(8760);
	expect(labels?.[0]).toBe("2027-01-01 00:00");
	expect(labels?.at(-1)).toBe("2027-12-31 23:00");
});

test("the length unit is singular at 1 and plural otherwise", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	const unit = screen.getByRole("combobox", { name: "Length unit" });
	expect(unit).toHaveTextContent(/^year(?!s)/);

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "2");

	// Assert
	expect(unit).toHaveTextContent(/^years/);
});

test("the length unit follows the number, so 01 is singular", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	const unit = screen.getByRole("combobox", { name: "Length unit" });

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "01");

	// Assert
	expect(unit).toHaveTextContent(/^year(?!s)/);
});

test("the every unit follows the every number", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Custom");
	const unit = screen.getByRole("combobox", { name: "Every unit" });
	expect(unit).toHaveTextContent(/^hour(?!s)/);

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Every" }));
	await user.type(screen.getByRole("textbox", { name: "Every" }), "3");

	// Assert
	expect(unit).toHaveTextContent(/^hours/);
});

test("each invalid field describes its own problem", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "" } });
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "0");

	// Assert
	expect(screen.getByLabelText("Starts")).toHaveAccessibleDescription(
		"Enter the start.",
	);
	expect(
		screen.getByRole("textbox", { name: "Length" }),
	).toHaveAccessibleDescription("Enter a whole number of at least 1.");
});

test("until a date starts from the last step of the length it replaces", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(
		<Harness
			initial={{
				mode: "define",
				start: "2027-03-01T00:00",
				length: "1",
				lengthUnit: "months",
			}}
		/>,
	);

	// Act
	await pick(user, "Length unit", "until a date");

	// Assert
	expect(screen.getByLabelText("Until")).toHaveValue("2027-03-31T23:00");
});

test("an empty start is refused and reported invalid", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "" } });

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent("Enter the start.");
	expect(screen.getByLabelText("Starts")).toBeInvalid();
	expect(screen.getByLabelText("Starts")).toHaveAccessibleDescription(
		"Enter the start.",
	);
	expect(validity.at(-1)).toBe(false);
	await user.click(screen.getByRole("button", { name: "None" }));
	expect(validity.at(-1)).toBe(true);
});

test("a custom step of 0 is refused and reported invalid", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Custom");

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Every" }));
	await user.type(screen.getByRole("textbox", { name: "Every" }), "0");

	// Assert
	expect(screen.getByRole("textbox", { name: "Every" })).toBeInvalid();
	expect(
		screen.getByRole("textbox", { name: "Every" }),
	).toHaveAccessibleDescription("Enter a whole number of hours of at least 1.");
	expect(screen.getByRole("status")).toHaveTextContent(
		"Enter a whole number of hours of at least 1.",
	);
	expect(validity.at(-1)).toBe(false);
});

test("until a date splits Starts and Until onto two rows and Use a length goes back", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await pick(user, "Length unit", "until a date");

	// Assert
	expect(screen.getByLabelText("Starts")).toBeInTheDocument();
	expect(screen.getByLabelText("Until")).toHaveValue("2027-12-31T23:00");
	expect(
		screen.queryByRole("textbox", { name: "Length" }),
	).not.toBeInTheDocument();
	expect(screen.getByRole("status")).toHaveTextContent(
		"8,760 steps · 2027-01-01 00:00 to 2027-12-31 23:00",
	);

	// Act
	await user.click(screen.getByRole("button", { name: "Use a length" }));

	// Assert
	expect(screen.queryByLabelText("Until")).not.toBeInTheDocument();
	expect(screen.getByRole("textbox", { name: "Length" })).toHaveValue("1");
});

test("an end date before the start is refused in the summary line", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Length unit", "until a date");

	// Act
	fireEvent.change(screen.getByLabelText("Until"), {
		target: { value: "2026-06-01T00:00" },
	});

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent(
		"The end date is before the start.",
	);
	expect(screen.getByLabelText("Until")).toBeInvalid();
	expect(screen.getByLabelText("Until")).toHaveAccessibleDescription(
		"The end date is before the start.",
	);
	expect(validity.at(-1)).toBe(false);
});

test("over 100,000 steps the summary turns red and the field reports invalid", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "20");

	// Assert
	const status = screen.getByRole("status");
	expect(status).toHaveTextContent("over the 100,000 limit");
	expect(status).toHaveTextContent(/^175,\d{3} steps/);
	expect(
		within(status)
			.getByText(/over the 100,000 limit/)
			.closest("span.text-destructive"),
	).not.toBeNull();
	expect(screen.getByRole("textbox", { name: "Length" })).toBeInvalid();
	expect(
		screen.getByRole("textbox", { name: "Length" }),
	).toHaveAccessibleDescription("At most 100,000 steps.");
	expect(validity.at(-1)).toBe(false);
	expect(timeAxisTimesteps(latest)).toEqual([]);
});

test("a length of 0 is refused and reported invalid", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await user.clear(screen.getByRole("textbox", { name: "Length" }));
	await user.type(screen.getByRole("textbox", { name: "Length" }), "0");

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent(
		"Enter a whole number of at least 1.",
	);
	expect(screen.getByRole("textbox", { name: "Length" })).toBeInvalid();
	expect(
		screen.getByRole("textbox", { name: "Length" }),
	).toHaveAccessibleDescription("Enter a whole number of at least 1.");
	expect(validity.at(-1)).toBe(false);
});

test("a daily step takes a date, not a time", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await pick(user, "Step", "Daily");

	// Assert
	expect(screen.getByLabelText("Starts")).toHaveAttribute("type", "date");
	expect(screen.getByLabelText("Starts")).toHaveValue("2027-01-01");
	expect(screen.getByRole("status")).toHaveTextContent(
		"365 steps · 2027-01-01 00:00 to 2027-12-31 00:00",
	);
});

test("Custom adds an every field, and minutes offer only 1, 5, 10, 15, 20 and 30", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);

	// Act
	await pick(user, "Step", "Custom");
	await pick(user, "Every unit", "minute");

	// Assert
	expect(screen.getByText("every")).toBeInTheDocument();
	await user.click(screen.getByRole("combobox", { name: "Every" }));
	const options = await screen.findAllByRole("option");
	expect(options.map((option) => option.textContent)).toEqual([
		"1",
		"5",
		"10",
		"15",
		"20",
		"30",
	]);
});

test("a length of hours or minutes is offered only for a step that small", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(<Harness initial={{ mode: "define" }} />);
	await pick(user, "Step", "Daily");

	// Act
	await user.click(screen.getByRole("combobox", { name: "Length unit" }));
	const options = await screen.findAllByRole("option");

	// Assert
	expect(options.map((option) => option.textContent)).toEqual([
		"day",
		"week",
		"month",
		"year",
		"until a date",
	]);
});

test("a month step from the 31st notes that short months use their last day", async () => {
	// Arrange
	const user = userEvent.setup();
	renderWithQuery(
		<Harness initial={{ mode: "define", start: "2027-01-31T00:00" }} />,
	);

	// Act
	await pick(user, "Step", "Monthly");

	// Assert
	expect(screen.getByRole("status")).toHaveTextContent(
		"Months without day 31 use their last day.",
	);
});
