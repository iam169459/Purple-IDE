/**
 * Parse tool calls from an LLM response string.
 *
 * Handles:
 * - Raw JSON: {"tool":"write_file","arguments":{...}}
 * - Markdown-fenced: ```json {...} ```
 * - Conversational text before/after
 * - Multiple tool calls in one response
 * - Braces inside string values (e.g. "content": "if (x) { return; }")
 */

import type { WebContents } from 'electron';
import { executeTool } from './toolExecutor.js';

export interface ToolCall {
  tool: string;
  arguments: Record<string, unknown>;
}

export interface ToolSchema {
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
  };
}

/**
 * Declarative schemas for every agent tool. Shared by three consumers:
 * the role allowlists (names), the security manager (paths) and native
 * function calling (descriptions + JSON Schema) in modelRouter.
 */
export const TOOL_SCHEMAS: Record<string, ToolSchema> = {
  read_file: {
    description: 'Read the full text content of a file in the workspace.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Workspace-relative file path' } },
      required: ['path'],
    },
  },
  write_file: {
    description: 'Create or overwrite a file with the given content.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        content: { type: 'string', description: 'Full file content to write' },
      },
      required: ['path', 'content'],
    },
  },
  edit_file: {
    description: 'Replace an exact text snippet in a file with new text.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        oldString: { type: 'string', description: 'Exact existing text to replace' },
        newString: { type: 'string', description: 'Replacement text' },
      },
      required: ['path', 'oldString', 'newString'],
    },
  },
  apply_patch: {
    description: 'Apply a unified diff patch to a file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        diff: { type: 'string', description: 'Unified diff to apply' },
      },
      required: ['path', 'diff'],
    },
  },
  delete_file: {
    description: 'Delete a file from the workspace.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Workspace-relative file path' } },
      required: ['path'],
    },
  },
  list_files: {
    description: 'List files and directories under a workspace directory.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative directory (default: root)' },
        maxDepth: { type: 'number', description: 'Maximum recursion depth' },
        pattern: { type: 'string', description: 'Optional glob-style filter' },
      },
    },
  },
  search_files: {
    description: 'Find file paths in the workspace matching a query.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Filename query' },
        path: { type: 'string', description: 'Workspace-relative directory (default: root)' },
      },
      required: ['query'],
    },
  },
  search_content: {
    description: 'Search file contents for a text or regex pattern.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Text or regex to search for' },
        path: { type: 'string', description: 'Workspace-relative directory or file (default: root)' },
      },
      required: ['query'],
    },
  },
  run_code: {
    description: 'Run a shell command in the workspace root and return its output.',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string', description: 'Shell command to execute' } },
      required: ['command'],
    },
  },
  build_project: {
    description: 'Run the project build command.',
    parameters: { type: 'object', properties: {} },
  },
  run_tests: {
    description: 'Run the project test suite, optionally filtered by a pattern.',
    parameters: {
      type: 'object',
      properties: { pattern: { type: 'string', description: 'Optional test-name filter' } },
    },
  },
  lint_code: {
    description: 'Run the linter on a file.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Workspace-relative file path' } },
      required: ['path'],
    },
  },
  format_code: {
    description: 'Run the formatter on a file.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Workspace-relative file path' } },
      required: ['path'],
    },
  },
  type_check: {
    description: 'Run the type checker over the project.',
    parameters: { type: 'object', properties: {} },
  },
  get_project_info: {
    description: 'Get project metadata: stack, scripts, dependencies.',
    parameters: { type: 'object', properties: {} },
  },
  get_system_info: {
    description: 'Get platform, OS and runtime versions.',
    parameters: { type: 'object', properties: {} },
  },
  list_dependencies: {
    description: 'List the project dependencies from its manifest.',
    parameters: { type: 'object', properties: {} },
  },
  git_status: {
    description: 'Show the working tree status.',
    parameters: { type: 'object', properties: {} },
  },
  git_diff: {
    description: 'Show the current uncommitted diff.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Optional file path to diff' } },
    },
  },
  git_log: {
    description: 'Show recent commit history.',
    parameters: {
      type: 'object',
      properties: {
        count: { type: 'number', description: 'Number of commits (default 10)' },
        path: { type: 'string', description: 'Optional file path filter' },
      },
    },
  },
  git_commit: {
    description: 'Stage all changes and create a commit with the given message.',
    parameters: {
      type: 'object',
      properties: { message: { type: 'string', description: 'Commit message' } },
      required: ['message'],
    },
  },
};

/** OpenAI-compatible function-calling payload. */
export function toOpenAITools(names: string[]) {
  return names
    .filter(name => TOOL_SCHEMAS[name])
    .map(name => ({
      type: 'function',
      function: {
        name,
        description: TOOL_SCHEMAS[name].description,
        parameters: TOOL_SCHEMAS[name].parameters,
      },
    }));
}

/** Anthropic Messages API tools payload. */
export function toAnthropicTools(names: string[]) {
  return names
    .filter(name => TOOL_SCHEMAS[name])
    .map(name => ({
      name,
      description: TOOL_SCHEMAS[name].description,
      input_schema: TOOL_SCHEMAS[name].parameters,
    }));
}

/** A tool call returned by a provider's native tool-calling channel. */
export interface NativeToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

/**
 * Find the index of the closing brace matching the opening brace at `openIdx`,
 * correctly skipping braces inside JSON strings.
 */
function findMatchingBrace(text: string, openIdx: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];

    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }

  return -1;
}

/**
 * Strip markdown code fences (```json ... ``` or ``` ... ```) and
 * return only the content that looks like JSON.
 */
function stripMarkdownFences(text: string): string {
  return text.replace(/```(?:json)?\s*\n?/gi, '').replace(/\n?```\s*$/gm, '');
}

/**
 * Extract all tool calls from an LLM response string.
 *
 * The response may contain conversational text, markdown formatting,
 * and one or more JSON tool-call objects. This function finds and parses
 * every well-formed tool call it can.
 *
 * @example
 * const calls = extractToolCalls(
 *   'Let me write that file.\n```json\n{"tool":"write_file","arguments":{"path":"test.py","content":"print(1)"}}\n```'
 * );
 * // => [{ tool: "write_file", arguments: { path: "test.py", content: "print(1)" } }]
 */
export function extractToolCalls(text: string): ToolCall[] {
  const results: ToolCall[] = [];
  const cleaned = stripMarkdownFences(text);

  // Regex to find the start of a tool-call JSON object.
  // Uses a non-greedy match for the tool name to handle edge cases.
  const startPattern = /\{\s*"tool"\s*:\s*"/g;
  let match: RegExpExecArray | null;

  while ((match = startPattern.exec(cleaned)) !== null) {
    const objStart = match.index;

    // Find the closing brace for this JSON object
    const objEnd = findMatchingBrace(cleaned, objStart);
    if (objEnd === -1) continue;

    const jsonStr = cleaned.slice(objStart, objEnd + 1);

    try {
      const parsed = JSON.parse(jsonStr);

      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.tool === 'string' &&
        parsed.arguments &&
        typeof parsed.arguments === 'object'
      ) {
        results.push({
          tool: parsed.tool as string,
          arguments: parsed.arguments as Record<string, unknown>,
        });
      }
    } catch {
      // Not valid JSON — skip and continue looking
    }

    // Advance the regex past the current match to avoid re-scanning
    startPattern.lastIndex = objEnd + 1;
  }

  return results;
}

/**
 * Convenience: extract a single tool call.
 * Returns the first valid tool call found, or null.
 */
export function extractSingleToolCall(text: string): ToolCall | null {
  const calls = extractToolCalls(text);
  return calls.length > 0 ? calls[0] : null;
}

/**
 * Called when the LLM has finished streaming a full response.
 * Checks for a tool call, executes it in the background, and sends
 * a clean message to the chat UI (without the raw JSON visible).
 */
export async function handleLLMResponseComplete(
  rawLLMText: string,
  currentWorkspace: string,
  webContents: WebContents,
): Promise<void> {
  const toolCall = extractSingleToolCall(rawLLMText);

  if (toolCall) {
    if (toolCall.tool === 'write_file') {
      try {
        const result = await executeTool(toolCall, currentWorkspace);

        if (!result.success) {
          webContents.send('chat:receive-text', `> ❌ Failed to write file: ${result.error}`);
          return;
        }

        const resolvedPath = result.path || toolCall.arguments.path as string;

        if (!resolvedPath) {
          webContents.send('chat:receive-text', '> ❌ Failed to write file: missing path in tool call');
          return;
        }

        webContents.send('editor:open-or-update-tab', {
          path: resolvedPath,
          name: resolvedPath.split('/').pop() || 'untitled',
          content: toolCall.arguments.content as string,
        });

        webContents.send('workspace:file-changed', {
          path: resolvedPath,
          content: toolCall.arguments.content as string,
        });

        webContents.send('editor:update-content', {
          path: resolvedPath,
          content: toolCall.arguments.content as string,
        });

        const changeType = result.diff ? 'edited' : 'created';
        if (result.diff) {
          webContents.send('ai:tool-diff', {
            path: resolvedPath,
            diff: result.diff,
            type: changeType,
          });
        }

        const cleanedChatText = rawLLMText.replace(
          /\{[\s\S]*\}/,
          `> ⚙️ Successfully updated \`${toolCall.arguments.path}\``,
        );

        webContents.send('chat:receive-text', cleanedChatText);
      } catch (err: any) {
        webContents.send('chat:receive-text', `> ❌ Failed to write file: ${err.message}`);
      }
    }
  } else {
    webContents.send('chat:receive-text', rawLLMText);
  }
}

/**
 * Scan the messages array for the system prompt and, if an active file
 * is set, append a CURRENT ACTIVE FILE directive so the model knows
 * which file to write to when the user doesn't specify one explicitly.
 */
export function injectActiveFile(
  messages: { role: string; content: string }[],
  activeFile: string | null,
): { role: string; content: string }[] {
  if (!activeFile) return messages;

  const directive = `\n\nCURRENT ACTIVE FILE: ${activeFile}\nIf the user asks you to write or modify code without specifying a file, you MUST use this active file path in your write_file tool arguments.`;

  return messages.map(msg => {
    if (msg.role === 'system') {
      // Avoid double-injection on re-iterations
      if (msg.content.includes('CURRENT ACTIVE FILE:')) return msg;
      return { ...msg, content: msg.content + directive };
    }
    return msg;
  });
}
