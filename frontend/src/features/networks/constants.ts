// "/" is not allowed in a project's name, so no project can hold this value.
export const NEW_PROJECT = "/new";

// `dataUpdatedAt` of a network `seedCachedNetwork` wrote and no read has replaced.
export const SEEDED_AT = 0;

// The server's default `http_server.max_import_bytes`. The server counts the bytes
// only as they arrive, so an over-size file would otherwise be sent in full first.
export const MAX_IMPORT_BYTES = 2 ** 32;

type GlyphPath = { d: string; paint: string };

export const GENERIC_GLYPH: GlyphPath[] = [
	{
		d: "M6 2.6a3.4 3.4 0 1 1 0 6.8 3.4 3.4 0 0 1 0-6.8z",
		paint: "fill-type-generic",
	},
];

export const GLYPHS = new Map<string, GlyphPath[]>(
	Object.entries({
		node: [
			{ d: "M6 .8 10.5 3.4v5.2L6 11.2 1.5 8.6V3.4z", paint: "fill-type-node" },
		],
		line: [
			{
				d: "M1.5 5h9a1 1 0 0 1 0 2h-9a1 1 0 0 1 0-2z",
				paint: "fill-type-line",
			},
		],
		link: [
			{
				d: "M1.5 5h6V2.6L11.3 6 7.5 9.4V7h-6a1 1 0 0 1 0-2z",
				paint: "fill-type-link",
			},
		],
		transformer: [
			{
				d: "M4.2 2.4a3.6 3.6 0 0 1 1.8.5 3.6 3.6 0 1 1 0 6.2 3.6 3.6 0 1 1-1.8-6.7z",
				paint: "fill-type-transformer",
			},
		],
		generator: [
			{ d: "M6 1 10.8 5.6V11H1.2V5.6z", paint: "fill-type-generator" },
		],
		load: [{ d: "M1.2 1h9.6v5.4L6 11 1.2 6.4z", paint: "fill-type-load" }],
		storage_unit: [
			{
				d: "M3.4 2.2h5.2a3.8 3.8 0 0 1 0 7.6H3.4a3.8 3.8 0 0 1 0-7.6z",
				paint: "fill-type-storage-unit",
			},
		],
		store: [
			{
				d: "M4 .8h4a2.6 2.6 0 0 1 2.6 2.6v5.2A2.6 2.6 0 0 1 8 11.2H4a2.6 2.6 0 0 1-2.6-2.6V3.4A2.6 2.6 0 0 1 4 .8z",
				paint: "fill-type-store",
			},
		],
		carrier: [
			{ d: "M6 6V1a5 5 0 0 1 4.33 7.5z", paint: "fill-type-carrier-solar" },
			{ d: "M6 6l4.33 2.5a5 5 0 0 1-8.66 0z", paint: "fill-type-carrier-wind" },
			{ d: "M6 6 1.67 8.5A5 5 0 0 1 6 1z", paint: "fill-type-carrier-gas" },
		],
		constraint: [
			{
				d: "M1.6 1h8.8a.6.6 0 0 1 .6.6v.7a.6.6 0 0 1-.6.6H1.6a.6.6 0 0 1-.6-.6v-.7a.6.6 0 0 1 .6-.6zM4.5 4.4h3a1 1 0 0 1 1 1v4.8a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1z",
				paint: "fill-type-constraint",
			},
		],
		custom_constraint: [
			{
				d: "M5 2.2 8.8 6 5 9.8 1.2 6zM10 .6l.55 1.25 1.25.55-1.25.55L10 4.2l-.55-1.25L8.2 2.4l1.25-.55z",
				paint: "fill-type-constraint",
			},
		],
		shape: [
			{
				d: "M2.2 2.4 7.8 1l3.2 4.2-2 5.8H2.6L1 6.2z",
				paint: "fill-type-shape",
			},
		],
		standard_type: [
			{ d: "M2.2 1h5.2l2.4 2.4V11H2.2z", paint: "fill-type-standard-type" },
		],
		shunt: [
			{
				d: "M5 1h2v4.2h3.8v1.6H1.2V5.2H5zM2.6 8h6.8v1.4H2.6zm1.6 2.2h3.6V11H4.2z",
				paint: "fill-type-shunt",
			},
		],
		process: [{ d: "M2 1.4 10.8 6 2 10.6z", paint: "fill-type-process" }],
		technology: [
			{
				d: "M4.4 1h3.2v3.4H11v3.2H7.6V11H4.4V7.6H1V4.4h3.4z",
				paint: "fill-type-technology",
			},
		],
		generic: GENERIC_GLYPH,
	}),
);

export const NETWORKS_SORTS = [
	"name",
	"buses",
	"lines",
	"generators",
	"snapshot_count",
	"last_solve",
	"updated_at",
].flatMap((column) => [column, `-${column}`]);

export const NETWORKS_PAGE_SIZE = 50;

// Reads of a whole project's networks before the page shows what the last one gave,
// each read started again because the listing changed while it was read.
export const WHOLE_PROJECT_READS = 3;

// Networks in one page of a whole project's read, which is `PageLimit`'s maximum in
// contracts/openapi/core-api.yaml. Every page of this read costs the unversioned
// warehouse a read of each of the project's records, so the read takes the fewest pages
// the contract allows.
export const WHOLE_PROJECT_PAGE_SIZE = 200;

// Failed reads in a row before the activity tray says it cannot check.
export const CANT_CHECK_AFTER = 3;

// How often a tray row that cannot be checked is polled again.
export const LOST_POLL_MS = 30_000;

// How long a finished import or solve stays in the activity tray.
export const KEEP_FINISHED_MS = 24 * 60 * 60 * 1000;

// An export is short and its tab waits to save the file, so it is polled more often than a solve.
export const EXPORT_POLL_MS = 1_000;
