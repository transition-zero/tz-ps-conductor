import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { Badge } from "./badge";
import { Timeline, TimelineItem, TimelineLink, TimelineTime } from "./timeline";

const ENTRIES = [
	{ id: "v6", title: "Tighten the northern limit", date: "29 Oct 2026" },
	{ id: "v5", title: "Add carriers", date: "29 Oct 2026" },
	{ id: "v4", title: "Placeholder demand", date: "29 Oct 2026" },
	{ id: "v3", title: "Raise the link limits", date: "28 Oct 2026" },
	{ id: "v2", title: "Hourly snapshots", date: "28 Oct 2026" },
	{ id: "v1", title: "First import", date: "28 Oct 2026" },
];

const meta = {
	component: Timeline,
	tags: ["draft"],
	render: (args) => (
		<div className="w-[808px] rounded-panel border bg-card">
			<Timeline aria-label="History" {...args}>
				{ENTRIES.map((entry, index) => (
					<TimelineItem key={entry.id} current={index === 0}>
						<TimelineLink
							href={`#${entry.id}`}
							aria-current={index === 0 ? "page" : undefined}
						>
							<span className="w-8 font-medium">{entry.id}</span>
							<span className="truncate">{entry.title}</span>
							{index === 0 && <Badge>current</Badge>}
							<TimelineTime>{entry.date}</TimelineTime>
						</TimelineLink>
					</TimelineItem>
				))}
			</Timeline>
		</div>
	),
} satisfies Meta<typeof Timeline>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {
	play: async ({ canvas, canvasElement }) => {
		const items = [
			...canvasElement.querySelectorAll("[data-slot=timeline-item]"),
		];
		const [current, older] = [
			...canvasElement.querySelectorAll("[data-slot=timeline-marker]"),
		] as [Element, Element];
		const rails = (item: Element | undefined) =>
			[...(item?.querySelectorAll("[data-slot=timeline-rail]") ?? [])] as [
				Element,
				Element,
			];
		const [aboveFirst, belowFirst] = rails(items.at(0));
		const [, belowLast] = rails(items.at(-1));

		await expect(canvas.getAllByRole("listitem")).toHaveLength(6);
		await expect(items.at(0)?.getBoundingClientRect().height).toBe(40);
		await expect(getComputedStyle(current).backgroundColor).not.toBe(
			getComputedStyle(older).backgroundColor,
		);
		await expect(getComputedStyle(aboveFirst).visibility).toBe("hidden");
		await expect(getComputedStyle(belowFirst).visibility).toBe("visible");
		await expect(getComputedStyle(belowLast).visibility).toBe("hidden");

		await userEvent.tab();
		await expect(canvas.getByRole("link", { current: "page" })).toHaveFocus();
		await userEvent.tab();
		await expect(canvas.getByRole("link", { name: /v5/ })).toHaveFocus();
	},
};
