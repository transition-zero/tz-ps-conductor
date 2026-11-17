// "/" is not allowed in a project's name, so no project can hold this value.
export const NEW_PROJECT = "/new";

// The server's default `http_server.max_import_bytes`. The server counts the bytes
// only as they arrive, so an over-size file would otherwise be sent in full first.
export const MAX_IMPORT_BYTES = 2 ** 30;

export const UNASSIGNED_PROJECT = "_unassigned";
