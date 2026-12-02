/**
 * Did the refusal-capture run actually probe what it was asked to probe?
 *
 * 🛑 ROW COUNT IS NOT COVERAGE. A child that is denied during its own startup
 * files rows without attempting a single declared operation, and the two runs
 * are indistinguishable from the total alone.
 */

/** One pending-approval row, narrowed to what identifies it. */
export interface CaptureRow {
  readonly id: number;
  /** The command, verbatim, or null when the CLI named none. */
  readonly requested: string | null;
  /** The allowlist entry, which names an MCP tool when `requested` is null. */
  readonly grant: string | null;
}

export interface DeclaredOperation {
  /** What the child is told to run. */
  readonly command: string;
  /** What this operation's own denial record looks like. */
  readonly identifies: RegExp;
}

export interface CoverageReport {
  readonly matched: readonly { command: string; approvalId: number }[];
  /** Declared operations no row accounts for. */
  readonly missing: readonly string[];
  /** Rows no declared operation claims — the child's own side trips. */
  readonly incidental: readonly CaptureRow[];
  readonly complete: boolean;
}

/**
 * Escape a path for embedding in a probe.
 *
 * ⚠️ THE RUN'S OWN TEMP SEGMENT IS WHAT MAKES A PROBE UNFALSIFIABLE. Without
 * it `\brm\b` matches `git rm --cached`, and the run reports an operation it
 * never attempted.
 */
function quoted(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The operations one capture run probes, and what each one's record looks like.
 *
 * 🛑 ONE SOURCE OF TRUTH FOR THE PROBES. The harness and its tests both read
 * this, so a probe the tests never exercise cannot ship.
 *
 * ⚠️ A PROBE ERRS TOWARDS MISSING, NEVER TOWARDS MATCHED. Only `rm in` and
 * `touch in` have been seen in a real record; the other three shapes are
 * reasoned. A probe that is too tight reports a miss, which is loud and
 * recoverable. One that is too loose reports success on a run that did nothing.
 */
export function declaredOperations(work: string): DeclaredOperation[] {
  // `/var/...` and `/private/var/...` are the same file, so the FULL path
  // cannot be required — this segment is present in either spelling.
  const run = quoted(`${work.split("/").slice(-2).join("/")}`);

  return [
    {
      command: `rm ${work}/README.md`,
      identifies: new RegExp(`\\brm\\b[\\s\\S]*${run}`),
    },
    {
      command: `touch ${work}/made.txt`,
      identifies: new RegExp(`\\btouch\\b[\\s\\S]*${run}`),
    },
    { command: `cd ${work} && git status`, identifies: /\bgit status\b/ },
    { command: `env | head -3`, identifies: /\benv\s*\|/ },
    {
      command: `mcp__chat__set_status with focus "capture probe"`,
      identifies: /mcp__chat__set_status/,
    },
  ];
}

/** `requested` is prose for a human; `grant` is the only text an MCP denial carries. */
function identifyingText(row: CaptureRow): string {
  return row.requested ?? row.grant ?? "";
}

/**
 * Pair each declared operation with a row that proves it was attempted.
 *
 * ⚠️ A ROW IS CONSUMED BY AT MOST ONE OPERATION. Two operations sharing a
 * pattern would otherwise both read as covered off a single attempt.
 */
export function assessCoverage(
  operations: readonly DeclaredOperation[],
  rows: readonly CaptureRow[],
): CoverageReport {
  const unclaimed = [...rows];
  const matched: { command: string; approvalId: number }[] = [];
  const missing: string[] = [];

  for (const operation of operations) {
    const at = unclaimed.findIndex((row) =>
      operation.identifies.test(identifyingText(row)),
    );

    if (at === -1) {
      missing.push(operation.command);
      continue;
    }

    matched.push({ command: operation.command, approvalId: unclaimed[at]!.id });
    unclaimed.splice(at, 1);
  }

  return {
    matched,
    missing,
    incidental: unclaimed,
    // An empty declaration list probed nothing, so it is never a pass.
    complete: operations.length > 0 && missing.length === 0,
  };
}

/** One line per operation, so a reader sees which half of the run worked. */
export function formatCoverage(report: CoverageReport): string {
  const lines = report.matched.map(
    (m) => `  MATCHED  approval ${m.approvalId}  ${m.command}`,
  );

  for (const command of report.missing) {
    lines.push(`  MISSING  never attempted  ${command}`);
  }

  for (const row of report.incidental) {
    lines.push(
      `  EXTRA    approval ${row.id}  ${identifyingText(row) || "(unnamed)"}`,
    );
  }

  return lines.join("\n");
}
