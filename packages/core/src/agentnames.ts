export const MCP_TOOLS = [
  "screenshot",
  "click",
  "double_click",
  "right_click",
  "move",
  "drag",
  "scroll",
  "type",
  "key",
  "find_and_click",
  "find_text",
  "run",
  "list_files",
  "copy_to_windows",
  "copy_from_windows",
  "status",
] as const
export type McpTool = (typeof MCP_TOOLS)[number]

export const isMcpTool = (s: string): s is McpTool =>
  (MCP_TOOLS as readonly string[]).includes(s)

export const CUA_EXTRAS = ["ui_find", "ui_click", "ocr_find"] as const
export type CuaExtra = (typeof CUA_EXTRAS)[number]

export const isCuaExtra = (s: string): s is CuaExtra =>
  (CUA_EXTRAS as readonly string[]).includes(s)
