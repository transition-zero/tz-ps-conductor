import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import styles from "./styles.css?raw";

const css = styles.replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(body: string) {
	return [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(
		([, name = "", value = ""]) => [name, value.replace(/\s+/g, " ")] as const,
	);
}

const light = new Map<string, string>();
const dark = new Map<string, string>();
for (const [, selector, body = ""] of css.matchAll(
	/^(\S[^{\n]*?)\s*\{([^}]*)\}/gm,
)) {
	for (const [name, value] of declarations(body)) {
		(selector === ".dark" ? dark : light).set(name, value);
	}
}

function rank([name, value]: [string, string]) {
	return dark.has(name) ? 0 : value.startsWith("var(") ? 2 : 1;
}

function byMode(a: [string, string], b: [string, string]) {
	return rank(a) - rank(b);
}

function Swatch({ value }: { value: string }) {
	return !/^(#|rgb|color-mix)/.test(value) ? null : (
		<span
			className="inline-block size-4 shrink-0 rounded-sm border border-border-strong"
			style={{ background: value }}
		/>
	);
}

function Value({ value }: { value: string }) {
	return (
		<td className="px-3 py-1.5">
			<span className="flex items-center gap-2 font-mono text-xs">
				<Swatch value={value} />
				{value}
			</span>
		</td>
	);
}

function TokenTable() {
	return (
		<table className="text-sm">
			<thead>
				<tr className="text-left">
					<th className="px-3 py-1.5">Variable</th>
					<th className="px-3 py-1.5">Light</th>
					<th className="px-3 py-1.5">Dark</th>
				</tr>
			</thead>
			<tbody>
				{[...light].sort(byMode).map(([name, value]) => (
					<tr key={name} className="border-t border-border">
						<th scope="row" className="px-3 py-1.5 text-left font-mono text-xs">
							{name}
						</th>
						<Value value={value} />
						<Value value={dark.get(name) ?? value} />
					</tr>
				))}
			</tbody>
		</table>
	);
}

const meta = {
	title: "Tokens",
	component: TokenTable,
	tags: ["review"],
} satisfies Meta<typeof TokenTable>;

export default meta;

export const Tokens: StoryObj<typeof meta> = {
	play: async ({ canvas }) => {
		const declared = new Set(css.match(/--[\w-]+(?=:)/g));

		await expect(canvas.getAllByRole("rowheader")).toHaveLength(declared.size);
	},
};
