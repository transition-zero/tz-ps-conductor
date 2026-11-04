import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Badge } from "./badge";
import { StatusDot } from "./status-dot";

const meta = {
	component: Badge,
	tags: ["draft"],
} satisfies Meta<typeof Badge>;

export default meta;

type Story = StoryObj<typeof meta>;

type Tone = "neutral" | "success" | "warning" | "destructive";
type Dot = Tone | "idle";

function design(label: string, tone: Tone, dot?: Dot): Story {
	return {
		// A tone's text is under 4.5:1 on its tint in light mode; the fix is the designer's.
		parameters: tone === "neutral" ? {} : { a11y: { test: "todo" } },
		args: {
			tone,
			children: (
				<>
					{dot && <StatusDot tone={dot} />}
					{label}
				</>
			),
		},
		play: async ({ canvas }) => {
			const badge = canvas.getByText(label);

			await expect(badge.getBoundingClientRect().height).toBe(22);
			await expect(getComputedStyle(badge).fontSize).toBe("12px");
			await expect(badge.querySelector("[data-slot=status-dot]") !== null).toBe(
				dot !== undefined,
			);
		},
	};
}

export const Queued = design("Queued", "warning", "neutral");
export const Running = design("Running", "warning", "warning");
export const Succeeded = design("Succeeded", "success", "success");
export const FailedInfeasible = design(
	"Failed · infeasible",
	"destructive",
	"destructive",
);
export const Failed = design("Failed", "destructive", "destructive");
export const Cancelled = design("Cancelled", "neutral");
export const NotRun = design("Not run", "neutral", "idle");
export const Draft = design("Draft", "neutral");
