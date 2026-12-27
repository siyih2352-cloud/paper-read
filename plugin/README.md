# PaperRead

Antigravity native MCP App plugin for local-first academic paper reading and AI knowledge base collaboration.

- **Agentero Vault Compatible**: Reads and writes `papers/<topic>/<id>/`, `NOTES.md`, `marks/*.json`, `notes/*.md`, and non-destructively reads `.agentero/catalog.sqlite` when present.
- **Default Vault**: `~/PaperRead` (configurable in Settings).
- **Views**:
  - Left Sidebar (`global`): Full-page paper library, topic folders, FTS5 search, import & settings.
  - Chat Side Pane (`aux_pane`): PDF reader + floating highlight/translate/attach-context/ask-Antigravity toolbar + adaptive split notes editor.
