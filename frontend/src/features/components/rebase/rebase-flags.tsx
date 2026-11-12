import { cn } from "cn";
import { useState } from "react";
import { Button } from "#/ui/components/button";
import { Input } from "#/ui/components/input";
import type { Choice, RebaseItem } from "../draft/rebase";
import { shownValue } from "../format-value";
import { type TypeNames, typeNameOf } from "../type-label";

export function Toggle({
	pressed,
	onClick,
	children,
}: {
	pressed: boolean;
	onClick: () => void;
	children: string;
}) {
	return (
		<Button
			variant={pressed ? "secondary" : "outline"}
			size="sm"
			aria-pressed={pressed}
			className={cn(pressed && "ring-2 ring-ring")}
			onClick={onClick}
		>
			{children}
		</Button>
	);
}

export function RebaseFlags({
	item,
	choice,
	version,
	typeNames,
	onChoose,
}: {
	item: RebaseItem;
	choice: Choice;
	version: string;
	typeNames: TypeNames;
	onChoose: (choice: Choice) => void;
}) {
	const [name, setName] = useState(item.taken?.suggestion ?? "");
	const drop = (
		<Toggle
			pressed={choice.drop === true}
			onClick={() => onChoose({ drop: true })}
		>
			Drop
		</Toggle>
	);
	return (
		<div className="flex basis-full flex-col gap-2 ps-16">
			{item.conflicts.map((conflict) => {
				const chosen = choice.drop
					? undefined
					: choice.fields?.[conflict.field];
				const pick = (side: "mine" | "theirs") =>
					onChoose({
						...choice,
						drop: undefined,
						fields: { ...choice.fields, [conflict.field]: side },
					});
				return (
					<div key={conflict.field} className="flex flex-col gap-1.5">
						<p className="text-muted-foreground">
							<span className="font-mono text-foreground">
								{conflict.field}
							</span>
							: {version} has{" "}
							<strong className="text-foreground">
								{shownValue(conflict.theirs)}
							</strong>{" "}
							· you set{" "}
							<strong className="text-foreground">
								{shownValue(conflict.mine)}
							</strong>{" "}
							from {shownValue(conflict.before)}
						</p>
						<div className="flex gap-2">
							<Toggle pressed={chosen === "mine"} onClick={() => pick("mine")}>
								{`Keep mine (${shownValue(conflict.mine)})`}
							</Toggle>
							<Toggle
								pressed={chosen === "theirs"}
								onClick={() => pick("theirs")}
							>
								{`Take theirs (${shownValue(conflict.theirs)})`}
							</Toggle>
						</div>
					</div>
				);
			})}
			{item.gone && (
				<div className="flex items-center gap-2">
					<p className="flex-1 text-muted-foreground">
						Deleted or renamed since you started.
					</p>
					{drop}
				</div>
			)}
			{item.taken !== undefined && (
				<div className="flex flex-col gap-1.5">
					<p className="text-muted-foreground">
						{version} already has a {typeNameOf(typeNames, item.entry.type)}{" "}
						named{" "}
						<span className="font-mono text-foreground">{item.taken.name}</span>
						.
					</p>
					<div className="flex items-center gap-2">
						<Input
							aria-label={`New name for ${item.taken.name}`}
							className="h-8 max-w-56 font-mono"
							value={name}
							onChange={(event) => {
								setName(event.target.value);
								if (choice.rename !== undefined) {
									onChoose({ ...choice, rename: event.target.value.trim() });
								}
							}}
						/>
						<Toggle
							pressed={choice.rename !== undefined && !choice.drop}
							onClick={() =>
								onChoose({ ...choice, drop: undefined, rename: name.trim() })
							}
						>
							Use this name
						</Toggle>
						{drop}
					</div>
				</div>
			)}
			{item.grew !== undefined && (
				<div className="flex flex-col gap-1.5">
					<p className="text-muted-foreground">
						In {version} the cascade also takes{" "}
						<span className="font-mono text-foreground">
							{item.grew.added
								.map((key) => `${typeNameOf(typeNames, key.type)} ${key.name}`)
								.join(", ")}
						</span>
						.
					</p>
					<div className="flex gap-2">
						<Toggle
							pressed={choice.keep === true && !choice.drop}
							onClick={() => onChoose({ keep: true })}
						>
							Delete them too
						</Toggle>
						{drop}
					</div>
				</div>
			)}
		</div>
	);
}
