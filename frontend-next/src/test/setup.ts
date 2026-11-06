// shortcut: stands in for MSW's server until the test chassis replaces this file.
const server = { listen: (_options: { onUnhandledFrame: "error" }) => {} };

server.listen({ onUnhandledFrame: "error" });
