import { notFound } from "@tanstack/react-router";
import { Component, type ReactNode } from "react";
import { expect, test } from "vitest";
import {
	ErrorBoundary,
	ErrorBoundaryFallback,
} from "@/components/error-boundary";
import { renderWithQuery as render, screen, userEvent } from "@/test/render";

let broken = true;

function Breaks() {
	if (broken) throw new TypeError("Cannot read properties of undefined");
	return <p>Drawn</p>;
}

function Panel({ children }: { children: ReactNode }) {
	return (
		<ErrorBoundary
			fallback={(error, reset) => (
				<ErrorBoundaryFallback
					title="The map could not be drawn"
					hint="Try again, or switch to another tab."
					error={error}
					onRetry={reset}
				/>
			)}
		>
			{children}
		</ErrorBoundary>
	);
}

test("a throw is drawn as an alert in its panel, and Try again draws it again", async () => {
	// Arrange
	broken = true;
	render(
		<>
			<Panel>
				<Breaks />
			</Panel>
			<p>Beside</p>
		</>,
	);
	const alert = screen.getByRole("alert");

	// Assert
	expect(alert).toHaveTextContent("The map could not be drawn");
	expect(alert).toHaveTextContent("Try again, or switch to another tab.");
	expect(alert).toHaveTextContent("Cannot read properties of undefined");
	expect(screen.getByText("Beside")).toBeVisible();

	// Act
	broken = false;
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));

	// Assert
	expect(screen.getByText("Drawn")).toBeVisible();
	expect(screen.queryByRole("alert")).toBeNull();
});

class Outer extends Component<{ children: ReactNode }, { caught?: string }> {
	state: { caught?: string } = {};
	static getDerivedStateFromError() {
		return { caught: "not found" };
	}
	render() {
		return this.state.caught ?? this.props.children;
	}
}

function Gone(): ReactNode {
	throw notFound();
}

test("a not-found passes on to the router's own page", () => {
	// Act
	render(
		<Outer>
			<Panel>
				<Gone />
			</Panel>
		</Outer>,
	);

	// Assert
	expect(screen.getByText("not found")).toBeInTheDocument();
	expect(screen.queryByRole("alert")).toBeNull();
});

function ThrowsObject(): ReactNode {
	throw { reason: "not an Error" };
}

test("a thrown value with no message draws no message line", () => {
	// Act
	render(
		<Panel>
			<ThrowsObject />
		</Panel>,
	);

	// Assert
	expect(screen.getByRole("alert")).not.toHaveTextContent("[object Object]");
});
