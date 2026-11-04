// Not shadcn CLI output: hand-written under the rule in frontend/CLAUDE.md. A file
// input as a drop zone, which the registry does not offer. `shadcn add` never touches it.
import {
	FileIcon,
	FolderOpenIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import { cn } from "cn";
import { type ComponentProps, useRef } from "react";
import { Button } from "@/ui/components/button";
import { formatSize } from "@/ui/lib/format-size";

export interface FileDropZoneLabels {
	prompt: string;
	over: string;
	overHint?: string;
	chooseFile: string;
	chooseFolder: string;
	chooseAnother: string;
}

interface FileDropZoneProps
	extends Omit<ComponentProps<"div">, "onBlur" | "children"> {
	// The hidden file input's, so a label can name it.
	id: string;
	accept: readonly string[];
	multiple?: boolean;
	file?: File;
	// Shown under the chosen file's name in place of its size.
	detail?: string;
	// A drag that holds files is over the drop target, which the caller owns.
	over?: boolean;
	disabled?: boolean;
	onFiles: (files: File[]) => void;
	// "Choose folder" shows only with this.
	onFolder?: () => void;
	onBlur?: () => void;
	labels?: Partial<FileDropZoneLabels>;
	// The id of the field's label, which then names the file button before its own text.
	buttonLabelledBy?: string;
}

function defaultLabels(
	accept: readonly string[],
	multiple: boolean,
): FileDropZoneLabels {
	const kinds = accept.join(" or ");
	return {
		prompt: multiple
			? `Drop ${kinds} files here, or`
			: `Drop a ${kinds} file here, or`,
		over: multiple ? "Drop to load them" : "Drop to load it",
		chooseFile: multiple ? "Choose files" : "Choose file",
		chooseFolder: "Choose folder",
		chooseAnother: "Choose another",
	};
}

export function FileDropZone({
	id,
	accept,
	multiple = false,
	file,
	detail,
	over = false,
	disabled = false,
	onFiles,
	onFolder,
	onBlur,
	labels,
	buttonLabelledBy,
	className,
	"aria-invalid": ariaInvalid,
	"aria-describedby": describedBy,
	...props
}: FileDropZoneProps) {
	// The zone's aria props go to the file input and its buttons, which a screen reader
	// meets, not to the zone.
	const invalid = ariaInvalid === true || ariaInvalid === "true";
	const input = useRef<HTMLInputElement>(null);
	const words = { ...defaultLabels(accept, multiple), ...labels };
	const state =
		over && !disabled
			? "over"
			: file !== undefined && !invalid
				? "loaded"
				: "idle";
	const choose = () => input.current?.click();
	const buttonId = `${id}-choose`;
	const labelledBy =
		buttonLabelledBy === undefined
			? undefined
			: `${buttonLabelledBy} ${buttonId}`;

	return (
		<div
			data-slot="file-drop-zone"
			data-state={state}
			data-invalid={invalid || undefined}
			className={cn(
				"rounded-lg border text-sm",
				state === "over" &&
					"grid justify-items-center gap-1 border-2 border-primary px-4 py-6 text-center",
				state === "loaded" && "flex items-center gap-3 bg-muted/40 p-3",
				state === "idle" &&
					"grid justify-items-center gap-3 border-dashed px-4 py-6 text-center",
				invalid && state === "idle" && "border-destructive text-destructive",
				className,
			)}
			{...props}
		>
			<input
				ref={input}
				id={id}
				type="file"
				accept={accept.join(",")}
				multiple={multiple}
				disabled={disabled}
				tabIndex={-1}
				className="sr-only"
				aria-invalid={invalid}
				aria-describedby={describedBy}
				onBlur={onBlur}
				onChange={(event) => {
					onFiles(Array.from(event.target.files ?? []));
					event.target.value = "";
				}}
			/>
			{state === "over" && (
				<>
					<span className="mb-1 flex size-9 items-center justify-center rounded-full bg-primary text-primary-foreground">
						<UploadSimpleIcon aria-hidden className="size-4" />
					</span>
					<p className="font-medium text-foreground">{words.over}</p>
					{words.overHint !== undefined && (
						<p className="text-muted-foreground text-xs">{words.overHint}</p>
					)}
				</>
			)}
			{state === "loaded" && file !== undefined && (
				<>
					<span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-background">
						<FileIcon aria-hidden className="size-4" />
					</span>
					<span className="grid min-w-0 flex-1">
						<span className="truncate font-medium">{file.name}</span>
						<span className="text-muted-foreground text-xs">
							{detail ?? formatSize(file.size)}
						</span>
					</span>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={disabled}
						id={buttonId}
						aria-labelledby={labelledBy}
						aria-describedby={describedBy}
						onClick={choose}
					>
						{words.chooseAnother}
					</Button>
				</>
			)}
			{state === "idle" && (
				<>
					<span
						className={cn(
							"flex size-9 items-center justify-center rounded-full bg-muted",
							!invalid && "text-muted-foreground",
						)}
					>
						<UploadSimpleIcon aria-hidden className="size-4" />
					</span>
					<p className="text-muted-foreground">{words.prompt}</p>
					<div className="flex flex-wrap justify-center gap-2">
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={disabled}
							className={cn(invalid && "text-destructive")}
							id={buttonId}
							aria-labelledby={labelledBy}
							aria-describedby={describedBy}
							aria-invalid={invalid || undefined}
							onClick={choose}
						>
							<FileIcon aria-hidden />
							{words.chooseFile}
						</Button>
						{onFolder !== undefined && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={disabled}
								className={cn(invalid && "text-destructive")}
								aria-describedby={describedBy}
								aria-invalid={invalid || undefined}
								onClick={onFolder}
							>
								<FolderOpenIcon aria-hidden />
								{words.chooseFolder}
							</Button>
						)}
					</div>
				</>
			)}
		</div>
	);
}
