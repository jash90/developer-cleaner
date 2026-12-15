/** Result of a tool's read-only preview, which the review runs on its own. */
export type ToolCheck =
  | { status: 'ok'; output: string }
  | { status: 'failed'; output: string };

interface CheckedTool {
  id: string;
  /** The read-only command, or null when the tool has none and only a scope check is possible. */
  preview: string | null;
}

export interface ToolApproval {
  approved: Set<string>;
  /** Tools not yet approved: a preview still running or failed, or a scope check not ticked. */
  pending: number;
  /** Previews not finished yet, for the progress line. */
  checking: number;
  /** Tools without a preview; one shared tick covers all of them. */
  unchecked: number;
}

/**
 * A tool with a preview is approved once its preview succeeded: the user no longer runs each
 * one and ticks a box. Tools without a preview share a single scope acknowledgement.
 */
export function toolApproval(tools: CheckedTool[], checks: Map<string, ToolCheck>, scopeAcknowledged: boolean): ToolApproval {
  const approved = new Set<string>();
  let checking = 0;
  let unchecked = 0;
  for (const tool of tools) {
    if (tool.preview) {
      const check = checks.get(tool.id);
      if (check?.status === 'ok') approved.add(tool.id);
      else if (!check) checking += 1;
    } else {
      unchecked += 1;
      if (scopeAcknowledged) approved.add(tool.id);
    }
  }
  return { approved, pending: tools.length - approved.size, checking, unchecked };
}
