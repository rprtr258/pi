/**
 * pi-rolling-compaction
 *
 * Codex-style rolling summarization for the pi coding agent.
 *
 * Pi's built-in auto-compaction only fires when the context is nearly full
 * (`contextTokens > contextWindow − reserveTokens`, reserve default 16k). On
 * large-context models (GLM, Qwen, Gemini-class — windows of 200k–1M) that
 * threshold sits at 95–98% of the window, past the point where output quality
 * has already degraded. This extension triggers pi's compaction once usage
 * crosses a PERCENTAGE of the window (default 50%), so the model always works
 * from a dense, current rolling summary instead of a degrading log.
 *
 * Hardening (v2, corrected against pi's real API — see CLAUDE.md Validation):
 *   - ctx.compact() is FIRE-AND-FORGET in pi's extension runner (never throws,
 *     never resolves to the caller). Success is tracked by the session_compact
 *     event; a 3-minute safety timer re-arms the guards if it never fires, so a
 *     failed summarization can't silently wedge all future compactions.
 *   - ctx.compact() internally aborts in-flight work first; a turn starting
 *     between our settle-check and the compact call would be killed. We watch
 *     before_agent_start and defer to that turn's settle instead.
 *   - A compactionPending flag ignores a second settle firing mid-compaction.
 *   - The safety timer closes over the agent_settled ctx. A session replacement
 *     (newSession/fork/switchSession/reload) during the grace period makes that
 *     ctx stale — using it throws. session_shutdown fires before teardown on
 *     all of those paths, and there the timer is cancelled.
 *
 * Config:
 *   - Edit THRESHOLD_PERCENT below, or set PI_AUTOCOMPACT_THRESHOLD env var
 *     (env var wins — handy for testing, e.g. PI_AUTOCOMPACT_THRESHOLD=1).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const THRESHOLD_PERCENT = 50;

export default function (pi: ExtensionAPI) {
  const threshold = Number(process.env.PI_AUTOCOMPACT_THRESHOLD ?? THRESHOLD_PERCENT);

  // Guard against compaction loops: remember token count at last trigger.
  // Only re-trigger once context has grown past that point again.
  let lastTriggerTokens: number | null = null;
  // True from trigger until the session_compact event confirms it landed
  // (or the safety timer below gives up). Blocks stacked compactions.
  // NOTE: ctx.compact() is FIRE-AND-FORGET by design (pi's extension runner
  // calls the internal compaction without awaiting or returning it — its
  // errors can never be caught here). "In flight" is therefore tracked by
  // EVENTS, not by awaiting the call.
  let compactionPending = false;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  // Set on before_agent_start, cleared at settle: a fresh turn is starting, so
  // compacting now (compact() aborts first) could kill it. Compact later.
  let newTurnStarting = false;

  pi.on("before_agent_start", async () => {
    newTurnStarting = true;
  });

  pi.on("agent_settled", async (_event, ctx) => {
    newTurnStarting = false;
    if (compactionPending) return;
    const usage = ctx.getContextUsage();
    if (!usage || usage.tokens === null || usage.percent === null) {
      return; // unknown (e.g. right after compaction, before next LLM response)
    }
    if (usage.percent < threshold) {
      return;
    }
    if (lastTriggerTokens !== null && usage.tokens <= lastTriggerTokens) {
      return; // context hasn't grown since last compaction — don't loop
    }
    if (newTurnStarting) {
      return; // a queued turn (e.g. a resume nudge) is taking over — let it run, compact at its settle
    }

    lastTriggerTokens = usage.tokens;
    compactionPending = true;
    ctx.ui.notify(
      `auto-compact: context at ${usage.percent.toFixed(1)}% of ${usage.contextWindow.toLocaleString()} tokens (threshold ${threshold}%) — compacting`,
      "info",
    );
    ctx.compact({
      customInstructions:
        "Create a rolling summary in the style of Codex auto-compaction: preserve goals, decisions and their rationale, current task state, file paths touched (read vs modified), and concrete next steps. Be dense and factual — this summary replaces the older conversation on future compactions too.",
    });
    // ctx.compact never throws to us and never resolves when done — the only
    // success signal is the session_compact event. If that event never comes
    // (summarization failed, was cancelled, process quirk), a stuck guard
    // would silently stop all future compactions. This safety timer re-arms
    // the guards after a grace period so the next grown settle retries.
    pendingTimer = setTimeout(() => {
      compactionPending = false;
      lastTriggerTokens = null;
      ctx.ui.notify(
        "auto-compact: no compaction landed within 3m — guards reset, will retry at next trigger",
        "warning",
      );
    }, 3 * 60_000);
    pendingTimer.unref?.(); // never keep pi alive on our account
  });

  // Reset the loop guard after a compaction lands so a genuinely re-grown
  // context can trigger again.
  pi.on("session_compact", async (event, ctx) => {
    if (pendingTimer) clearTimeout(pendingTimer);
    compactionPending = false;
    lastTriggerTokens = null;
    const entry = event.compactionEntry;
    ctx.ui.notify(
      `auto-compact: done (reason=${event.reason}, tokensBefore=${entry.tokensBefore.toLocaleString()})`,
      "info",
    );
  });

  // The safety timer closes over the agent_settled ctx. If the session is
  // replaced (newSession/fork/switchSession) or reloaded during the grace
  // period, that ctx goes stale and firing the timer throws "extension ctx
  // is stale" on ctx.ui. session_shutdown reaches this instance before
  // teardown on every one of those paths (quit included), so cancelling
  // here is the one guaranteed chance to defuse the timer.
  pi.on("session_shutdown", async () => {
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = undefined;
  });
}
