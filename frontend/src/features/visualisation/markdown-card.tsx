import { useLingui } from "@lingui/react/macro";
import { Placeholder } from "@tiptap/extension-placeholder";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import { Markdown } from "@tiptap/markdown";
import { Plugin } from "@tiptap/pm/state";
import {
	type Editor,
	EditorContent,
	Extension,
	useEditor,
	useEditorState,
} from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { type ReactNode, useState } from "react";
import { ON_MAC } from "@/features/drafts/constants";
import type { MarkdownCard as MarkdownCardContent } from "@/features/visualisation/model";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import {
	Bold,
	ChevronDownIcon,
	Code,
	Heading,
	Heading1,
	Heading2,
	Heading3,
	Italic,
	Link,
	List,
	ListOrdered,
	ListTodo,
	Minus,
	Pilcrow,
	Redo2,
	SquareCode,
	Strikethrough,
	Table,
	TextQuote,
	Undo2,
} from "@/ui/icons";
import { Input } from "@/ui/input";
import { Kbd } from "@/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const MARKDOWN_LENGTH = 10_000;
const LINKED = /^(https?:|mailto:)/i;

const PROSE =
	"prose prose-sm prose-stone dark:prose-invert max-w-none prose-headings:font-semibold prose-h1:text-2xl prose-h2:text-lg prose-h3:text-base prose-li:my-0.5 prose-table:text-sm [&_li]:marker:text-foreground [&_li>p]:my-0 [&_td>p]:my-0 [&_th>p]:my-0 prose-table:my-0 prose-th:px-2 prose-td:px-2 [&_tr>*:first-child]:ps-0 [&_.tableWrapper]:my-5 [&_.tableWrapper]:overflow-x-auto [&_pre]:overflow-x-auto [&_ul[data-type=taskList]]:ps-0 [&_li[data-type=taskItem]]:flex [&_li[data-type=taskItem]]:gap-2 [&_li[data-type=taskItem]>label]:mt-0.5";

// Refuses a change that takes the Markdown past the limit, but lets a longer text shrink.
const Limit = Extension.create({
	name: "markdownLimit",
	addProseMirrorPlugins() {
		const { editor } = this;
		const length = (doc: { toJSON: () => object }) =>
			editor.markdown?.serialize(doc.toJSON()).length ?? 0;
		return [
			new Plugin({
				filterTransaction: (transaction, state) => {
					if (!transaction.docChanged) return true;
					const after = length(transaction.doc);
					return after <= MARKDOWN_LENGTH || after <= length(state.doc);
				},
			}),
		];
	},
});

const MARKED =
	/^\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|---|\|)|\*\*.+\*\*|~~.+~~|`.+`|\[.+\]\(.+\)/m;

// Plain text that reads as Markdown is pasted as what it marks up.
const PasteMarkdown = Extension.create({
	name: "pasteMarkdown",
	addProseMirrorPlugins() {
		const { editor } = this;
		return [
			new Plugin({
				props: {
					handlePaste: (_, event) => {
						const text = event.clipboardData?.getData("text/plain");
						if (!text || !editor.markdown || !MARKED.test(text)) return false;
						return editor.commands.insertContent(editor.markdown.parse(text));
					},
				},
			}),
		];
	},
});

function extensions(placeholder?: string) {
	return [
		StarterKit.configure({
			heading: { levels: [1, 2, 3] },
			underline: false,
			link: {
				openOnClick: false,
				isAllowedUri: (url) => LINKED.test(url),
				HTMLAttributes: { target: "_blank", rel: "noreferrer" },
			},
		}),
		TableKit.configure({ table: { resizable: false, renderWrapper: true } }),
		TaskList,
		TaskItem.configure({ nested: true }),
		Markdown,
		...(placeholder === undefined
			? []
			: [Placeholder.configure({ placeholder }), Limit, PasteMarkdown]),
	];
}

/** A Markdown card on the dashboard: its text drawn read-only, scrolling past its rows. */
export function MarkdownCard({
	card,
	name,
	actions,
}: {
	card: Pick<MarkdownCardContent, "markdown">;
	name: string;
	/** The grip and the ⋯ menu, shown at the top right on hover and focus. */
	actions?: ReactNode;
}) {
	const editor = useEditor(
		{
			extensions: extensions(),
			content: card.markdown,
			contentType: "markdown",
			editable: false,
		},
		[card.markdown],
	);
	return (
		<section
			aria-label={name}
			className="relative size-full min-w-0 rounded-lg border bg-card"
		>
			<EditorContent
				editor={editor}
				// Safari does not focus a scroller on its own; without this, keyboard users cannot scroll long text.
				tabIndex={0}
				className={cn(PROSE, "size-full overflow-auto px-5 py-4")}
			/>
			{actions && (
				<div className="absolute end-2 top-2 flex gap-0.5 opacity-0 transition-opacity group-focus-within/frame:opacity-100 group-hover/frame:opacity-100">
					{actions}
				</div>
			)}
		</section>
	);
}

/** A Markdown card in its editor: typed into in place, a toolbar along its top. */
export function MarkdownCardEditor({
	card,
	name,
	onChange,
}: {
	card: Pick<MarkdownCardContent, "markdown">;
	name: string;
	onChange: (markdown: string) => void;
}) {
	const { t, i18n } = useLingui();
	const editor = useEditor({
		extensions: extensions(
			t`Type # and a space for a heading, or - and a space for a list`,
		),
		content: card.markdown,
		contentType: "markdown",
		autofocus: "end",
		editorProps: { attributes: { "aria-label": name } },
		// The empty line the editor keeps last is not the card's text.
		onUpdate: ({ editor }) => onChange(editor.getMarkdown().trimEnd()),
	});
	const used = i18n.number(card.markdown.length);
	const most = i18n.number(MARKDOWN_LENGTH);
	return (
		<div className="flex flex-col gap-2">
			<section
				aria-label={name}
				className="w-full min-w-0 rounded-lg border bg-card focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50"
			>
				<MarkdownCardToolbar editor={editor} />
				<EditorContent
					editor={editor}
					className={cn(PROSE, "px-5 py-4 [&_.ProseMirror]:outline-none")}
				/>
			</section>
			<p className="text-muted-foreground text-xs tabular-nums">
				{t`${used} of ${most} characters`}
			</p>
		</div>
	);
}

const MOD = ON_MAC ? "⌘" : "Ctrl+";
const ALT = ON_MAC ? "⌥" : "Alt+";
const SHIFT = ON_MAC ? "⇧" : "Shift+";

function MarkdownCardTool({
	label,
	keys,
	pressed,
	disabled,
	onClick,
	children,
}: {
	label: string;
	keys?: string;
	pressed?: boolean;
	disabled?: boolean;
	onClick: () => void;
	children: ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={label}
						aria-pressed={pressed}
						disabled={disabled}
						className="aria-pressed:bg-muted aria-pressed:text-foreground"
						onClick={onClick}
					/>
				}
			>
				{children}
			</TooltipTrigger>
			<TooltipContent side="bottom">
				{label}
				{keys && <Kbd>{keys}</Kbd>}
			</TooltipContent>
		</Tooltip>
	);
}

function MarkdownCardGap() {
	return <span aria-hidden className="mx-1 h-5 w-px bg-border" />;
}

function MarkdownCardToolbar({ editor }: { editor: Editor }) {
	const { t } = useLingui();
	const state = useEditorState({
		editor,
		selector: ({ editor }) => ({
			undo: editor.can().undo(),
			redo: editor.can().redo(),
			level: ([1, 2, 3] as const).find((level) =>
				editor.isActive("heading", { level }),
			),
			bulleted: editor.isActive("bulletList"),
			numbered: editor.isActive("orderedList"),
			task: editor.isActive("taskList"),
			quote: editor.isActive("blockquote"),
			codeBlock: editor.isActive("codeBlock"),
			bold: editor.isActive("bold"),
			italic: editor.isActive("italic"),
			strike: editor.isActive("strike"),
			code: editor.isActive("code"),
			link: editor.isActive("link"),
		}),
	});
	const chain = () => editor.chain().focus();
	const headings = [
		{ level: 1, icon: <Heading1 />, name: t`Heading 1` },
		{ level: 2, icon: <Heading2 />, name: t`Heading 2` },
		{ level: 3, icon: <Heading3 />, name: t`Heading 3` },
	] as const;
	const lists = [
		{
			key: "bulleted",
			icon: <List />,
			name: t`Bulleted`,
			keys: 8,
			run: () => chain().toggleBulletList().run(),
		},
		{
			key: "numbered",
			icon: <ListOrdered />,
			name: t`Numbered`,
			keys: 7,
			run: () => chain().toggleOrderedList().run(),
		},
		{
			key: "task",
			icon: <ListTodo />,
			name: t`Task`,
			keys: 9,
			run: () => chain().toggleTaskList().run(),
		},
	] as const;
	const listed = state.bulleted || state.numbered || state.task;
	return (
		<div
			role="toolbar"
			aria-label={t`Format`}
			className="flex flex-wrap items-center gap-0.5 border-b px-2 py-1.5"
		>
			<MarkdownCardTool
				label={t`Undo`}
				keys={`${MOD}Z`}
				disabled={!state.undo}
				onClick={() => chain().undo().run()}
			>
				<Undo2 />
			</MarkdownCardTool>
			<MarkdownCardTool
				label={t`Redo`}
				keys={`${SHIFT}${MOD}Z`}
				disabled={!state.redo}
				onClick={() => chain().redo().run()}
			>
				<Redo2 />
			</MarkdownCardTool>
			<MarkdownCardGap />
			<DropdownMenu>
				<MarkdownCardMenuTrigger
					label={t`Heading`}
					pressed={state.level !== undefined}
				>
					<Heading />
				</MarkdownCardMenuTrigger>
				<DropdownMenuContent align="start" className="w-44">
					<DropdownMenuItem onClick={() => chain().setParagraph().run()}>
						<Pilcrow />
						{t`Paragraph`}
						<Kbd className="ms-auto">{`${MOD}${ALT}0`}</Kbd>
					</DropdownMenuItem>
					{headings.map(({ level, icon, name }) => (
						<DropdownMenuItem
							key={level}
							onClick={() => chain().toggleHeading({ level }).run()}
						>
							{icon}
							{name}
							<Kbd className="ms-auto">{`${MOD}${ALT}${level}`}</Kbd>
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
			<DropdownMenu>
				<MarkdownCardMenuTrigger label={t`List`} pressed={listed}>
					<List />
				</MarkdownCardMenuTrigger>
				<DropdownMenuContent align="start" className="w-44">
					{lists.map(({ key, icon, name, keys, run }) => (
						<DropdownMenuItem key={key} onClick={run}>
							{icon}
							{name}
							<Kbd className="ms-auto">{`${SHIFT}${MOD}${keys}`}</Kbd>
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
			<MarkdownCardTool
				label={t`Quote`}
				keys={`${SHIFT}${MOD}B`}
				pressed={state.quote}
				onClick={() => chain().toggleBlockquote().run()}
			>
				<TextQuote />
			</MarkdownCardTool>
			<MarkdownCardTool
				label={t`Code block`}
				keys={`${MOD}${ALT}C`}
				pressed={state.codeBlock}
				onClick={() => chain().toggleCodeBlock().run()}
			>
				<SquareCode />
			</MarkdownCardTool>
			<MarkdownCardGap />
			<MarkdownCardTool
				label={t`Bold`}
				keys={`${MOD}B`}
				pressed={state.bold}
				onClick={() => chain().toggleBold().run()}
			>
				<Bold />
			</MarkdownCardTool>
			<MarkdownCardTool
				label={t`Italic`}
				keys={`${MOD}I`}
				pressed={state.italic}
				onClick={() => chain().toggleItalic().run()}
			>
				<Italic />
			</MarkdownCardTool>
			<MarkdownCardTool
				label={t`Strikethrough`}
				keys={`${SHIFT}${MOD}S`}
				pressed={state.strike}
				onClick={() => chain().toggleStrike().run()}
			>
				<Strikethrough />
			</MarkdownCardTool>
			<MarkdownCardTool
				label={t`Code`}
				keys={`${MOD}E`}
				pressed={state.code}
				onClick={() => chain().toggleCode().run()}
			>
				<Code />
			</MarkdownCardTool>
			<MarkdownCardLink editor={editor} pressed={state.link} />
			<MarkdownCardGap />
			<MarkdownCardTool
				label={t`Insert a table`}
				onClick={() =>
					chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
				}
			>
				<Table />
			</MarkdownCardTool>
			<MarkdownCardTool
				label={t`Insert a divider`}
				onClick={() => chain().setHorizontalRule().run()}
			>
				<Minus />
			</MarkdownCardTool>
		</div>
	);
}

function MarkdownCardMenuTrigger({
	label,
	pressed,
	children,
}: {
	label: string;
	pressed: boolean;
	children: ReactNode;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<DropdownMenuTrigger
						render={
							<Button
								variant="ghost"
								size="sm"
								aria-label={label}
								aria-pressed={pressed}
								className="gap-0.5 px-1.5 aria-pressed:bg-muted aria-pressed:text-foreground"
							/>
						}
					/>
				}
			>
				{children}
				<ChevronDownIcon className="size-3! text-muted-foreground" />
			</TooltipTrigger>
			<TooltipContent side="bottom">{label}</TooltipContent>
		</Tooltip>
	);
}

function MarkdownCardLink({
	editor,
	pressed,
}: {
	editor: Editor;
	pressed: boolean;
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const [url, setUrl] = useState("");
	const apply = () => {
		const href = url.trim();
		const chain = editor.chain().focus().extendMarkRange("link");
		if (href === "") chain.unsetLink().run();
		else
			chain
				.setLink({ href: LINKED.test(href) ? href : `https://${href}` })
				.run();
		setOpen(false);
	};
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				if (next) setUrl(editor.getAttributes("link").href ?? "");
				setOpen(next);
			}}
		>
			<Tooltip>
				<TooltipTrigger
					render={
						<PopoverTrigger
							render={
								<Button
									variant="ghost"
									size="icon-sm"
									aria-label={t`Link`}
									aria-pressed={pressed}
									className="aria-pressed:bg-muted aria-pressed:text-foreground"
								/>
							}
						/>
					}
				>
					<Link />
				</TooltipTrigger>
				<TooltipContent side="bottom">{t`Link`}</TooltipContent>
			</Tooltip>
			<PopoverContent align="start" className="w-72 p-2">
				<form
					className="flex gap-1.5"
					onSubmit={(event) => {
						event.preventDefault();
						apply();
					}}
				>
					<Input
						aria-label={t`URL`}
						autoComplete="off"
						value={url}
						onChange={(event) => setUrl(event.target.value)}
					/>
					<Button type="submit">{t`Apply`}</Button>
				</form>
			</PopoverContent>
		</Popover>
	);
}
