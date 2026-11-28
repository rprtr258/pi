/**
 * Questionnaire Tool - Unified tool for asking single or multiple questions
 *
 * Single question: option list identical to the removed "question" tool's form
 * Multiple questions: tab bar navigation between questions
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Editor, type EditorTheme, Key, matchesKey, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";

// Types
type QuestionOption = {
  value?: string,
  label: string,
  description?: string,
}

type RenderOption = QuestionOption & { isOther?: boolean };

type Question = {
  id: string,
  label: string,
  prompt: string,
  options: QuestionOption[],
  allowOther: boolean,
}

type Answer = {
  id: string,
  value: string,
  label: string,
  wasCustom: boolean,
  index?: number,
}

type QuestionnaireResult = {
  questions: Question[],
  answers: Answer[],
  cancelled: boolean,
}

// Schema
const QuestionOptionSchema = Type.Object({
  // value is hidden by the harness prompt renderer (any property named "value" is stripped),
  // so it must stay optional: models can never see or send it in this session type.
  value: Type.Optional(Type.String({ description: "Value stored in the answer record; defaults to label when omitted" })),
  label: Type.String({ description: "Display label for the option" }),
  description: Type.Optional(Type.String({ description: "Optional description shown below label" })),
});

const QuestionSchema = Type.Object({
  id: Type.String({ description: "Unique identifier for this question" }),
  label: Type.Optional(
    Type.String({
      description: "Short contextual label for tab bar, e.g. 'Scope', 'Priority' (defaults to Q1, Q2)",
    }),
  ),
  prompt: Type.String({ description: "The full question text to display" }),
  options: Type.Array(QuestionOptionSchema, { description: "Available options to choose from" }),
  allowOther: Type.Optional(Type.Boolean({ description: "Allow 'Type something' option (default: true)" })),
});

const QuestionnaireParams = Type.Object({
  questions: Type.Union([QuestionSchema, Type.Array(QuestionSchema)], {
    description: "A single question or an array of questions to ask the user",
  }),
});

function errorResult(
  message: string,
  questions: Question[] = [],
): { content: { type: "text", text: string }[], details: QuestionnaireResult } {
  return {
    content: [{ type: "text", text: message }],
    details: { questions, answers: [], cancelled: true },
  };
}

export default function questionnaire(pi: ExtensionAPI) {
  pi.registerTool({
    name: "questionnaire",
    label: "Questionnaire",
    description:
      "Ask the user one or more questions; accepts a single question or an array of questions. Use for clarifying requirements, getting preferences, or confirming decisions. Single questions show a simple option list; multiple questions show a tab-based interface.",
    parameters: QuestionnaireParams,

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (!ctx.hasUI) {
        return errorResult("Error: UI not available (running in non-interactive mode)");
      }
      const rawQuestions = Array.isArray(params.questions) ? params.questions : [params.questions];
      if (rawQuestions.length === 0) {
        return errorResult("Error: No questions provided");
      }

      // Normalize questions with defaults
      const questions: Question[] = rawQuestions.map((q, i) => ({
        ...q,
        label: q.label || `Q${i + 1}`,
        allowOther: q.allowOther !== false,
      }));

      const isMulti = questions.length > 1;
      const totalTabs = questions.length + 1; // questions + Submit

      const result = await ctx.ui.custom<QuestionnaireResult>((tui, theme, _kb, done) => {
        // State
        let currentTab = 0;
        let optionIndex = 0;
        let inputMode = false;
        let inputQuestionId: string | null = null;
        let cachedLines: string[] | undefined;
        let cachedWidth: number | undefined;
        const answers = new Map<string, Answer>();

        // Editor for "Type something" option
        const editorTheme: EditorTheme = {
          borderColor: (s) => theme.fg("accent", s),
          selectList: {
            selectedPrefix: (t) => theme.fg("accent", t),
            selectedText: (t) => theme.fg("accent", t),
            description: (t) => theme.fg("muted", t),
            scrollInfo: (t) => theme.fg("dim", t),
            noMatch: (t) => theme.fg("warning", t),
          },
        };
        const editor = new Editor(tui, editorTheme);

        // Helpers
        function refresh() {
          cachedLines = undefined;
          cachedWidth = undefined;
          tui.requestRender();
        }

        function submit(cancelled: boolean) {
          done({ questions, answers: Array.from(answers.values()), cancelled });
        }

        function currentQuestion(): Question | undefined {
          return questions[currentTab];
        }

        function currentOptions(): RenderOption[] {
          const q = currentQuestion();
          if (!q) return [];
          const opts: RenderOption[] = [...q.options];
          if (q.allowOther) {
            opts.push({ value: "__other__", label: "Type something.", isOther: true });
          }
          return opts;
        }

        function allAnswered(): boolean {
          return questions.every((q) => answers.has(q.id));
        }

        function advanceAfterAnswer() {
          if (!isMulti) {
            submit(false);
            return;
          }
          if (currentTab < questions.length - 1) {
            currentTab++;
          } else {
            currentTab = questions.length; // Submit tab
          }
          optionIndex = 0;
          refresh();
        }

        function saveAnswer(questionId: string, value: string, label: string, wasCustom: boolean, index?: number) {
          answers.set(questionId, { id: questionId, value, label, wasCustom, index });
        }

        // Editor submit callback
        editor.onSubmit = (value) => {
          if (!inputQuestionId) return;
          const trimmed = value.trim();
          if (!trimmed && !isMulti) {
            // Single-question mode keeps the removed "question" tool's behavior:
            // empty submit returns to the options list instead of recording an answer.
            inputMode = false;
            inputQuestionId = null;
            editor.setText("");
            refresh();
            return;
          }
          const answer = trimmed || "(no response)";
          saveAnswer(inputQuestionId, answer, answer, true);
          inputMode = false;
          inputQuestionId = null;
          editor.setText("");
          advanceAfterAnswer();
        };

        function handleInput(data: string) {
          // Input mode: route to editor
          if (inputMode) {
            if (matchesKey(data, Key.escape)) {
              inputMode = false;
              inputQuestionId = null;
              editor.setText("");
              refresh();
              return;
            }
            editor.handleInput(data);
            refresh();
            return;
          }

          const q = currentQuestion();
          const opts = currentOptions();

          // Tab navigation (multi-question only)
          if (isMulti) {
            if (matchesKey(data, Key.tab) || matchesKey(data, Key.right)) {
              currentTab = (currentTab + 1) % totalTabs;
              optionIndex = 0;
              refresh();
              return;
            }
            if (matchesKey(data, Key.shift("tab")) || matchesKey(data, Key.left)) {
              currentTab = (currentTab - 1 + totalTabs) % totalTabs;
              optionIndex = 0;
              refresh();
              return;
            }
          }

          // Submit tab
          if (currentTab === questions.length) {
            if (matchesKey(data, Key.enter) && allAnswered()) {
              submit(false);
            } else if (matchesKey(data, Key.escape)) {
              submit(true);
            }
            return;
          }

          // Option navigation
          if (matchesKey(data, Key.up)) {
            optionIndex = Math.max(0, optionIndex - 1);
            refresh();
            return;
          }
          if (matchesKey(data, Key.down)) {
            optionIndex = Math.min(opts.length - 1, optionIndex + 1);
            refresh();
            return;
          }

          // Select option
          if (matchesKey(data, Key.enter) && q) {
            const opt = opts[optionIndex];
            if (!opt) {
              refresh();
              return;
            }
            if (opt.isOther) {
              inputMode = true;
              inputQuestionId = q.id;
              editor.setText("");
              refresh();
              return;
            }
            saveAnswer(q.id, opt.value ?? opt.label, opt.label, false, optionIndex + 1);
            advanceAfterAnswer();
            return;
          }

          // Cancel
          if (matchesKey(data, Key.escape)) {
            submit(true);
          }
        }

        function render(width: number): string[] {
          if (cachedLines && cachedWidth === width) return cachedLines;

          const lines: string[] = [];
          const q = currentQuestion();
          const opts = currentOptions();

          // Helper to add truncated line
          const add = (s: string) => lines.push(truncateToWidth(s, width));

          // Wrap long text (option labels, descriptions) onto multiple lines
          // instead of clipping it with an ellipsis. `indent` prefixes the first
          // line; continuation lines get a plain-space pad of the same visible
          // width so the block stays aligned. truncateToWidth is a safety net
          // for unbreakable single words only.
          const addWrapped = (indent: string, s: string) => {
            const pad = " ".repeat(visibleWidth(indent));
            const wrapped = wrapTextWithAnsi(s, Math.max(1, width - pad.length));
            lines.push(...wrapped.map((line, i) => truncateToWidth((i === 0 ? indent : pad) + line, width, "")));
          };

          add(theme.fg("accent", "─".repeat(width)));

          // Tab bar (multi-question only)
          if (isMulti) {
            const tabs: string[] = ["← "];
            for (const [i, question] of questions.entries()) {
              const isActive = i === currentTab;
              const isAnswered = answers.has(question.id);
              const lbl = question.label;
              const box = isAnswered ? "■" : "□";
              const color = isAnswered ? "success" : "muted";
              const text = ` ${box} ${lbl} `;
              const styled = isActive ? theme.bg("selectedBg", theme.fg("text", text)) : theme.fg(color, text);
              tabs.push(`${styled} `);
            }
            const canSubmit = allAnswered();
            const isSubmitTab = currentTab === questions.length;
            const submitText = " ✓ Submit ";
            const submitStyled = isSubmitTab
              ? theme.bg("selectedBg", theme.fg("text", submitText))
              : theme.fg(canSubmit ? "success" : "dim", submitText);
            tabs.push(`${submitStyled} →`);
            add(` ${tabs.join("")}`);
            lines.push("");
          }

          // Helper to render options list
          function renderOptions() {
            for (const [i, opt] of opts.entries()) {
              const selected = i === optionIndex;
              const isOther = opt.isOther === true;
              const prefix = selected ? theme.fg("accent", "> ") : "  ";
              const color = selected ? "accent" : "text";
              // Mark "Type something" differently when in input mode
              if (isOther && inputMode) {
                addWrapped(prefix, theme.fg("accent", `${i + 1}. ${opt.label} ✎`));
              } else {
                addWrapped(prefix, theme.fg(color, `${i + 1}. ${opt.label}`));
              }
              if (opt.description) {
                addWrapped("     ", theme.fg("muted", opt.description));
              }
            }
          }

          // Content
          const renderPrompt = (q: Question) => {
            // Single-question mode must match the removed "question" tool's form
            // exactly, which wrapped the prompt via addWrapped (aligned continuation).
            if (isMulti) {
              for (const line of wrapTextWithAnsi(theme.fg("text", ` ${q.prompt}`), width)) {
                add(line);
              }
            } else {
              addWrapped(" ", theme.fg("text", q.prompt));
            }
          };

          if (inputMode && q) {
            renderPrompt(q);
            lines.push("");
            // Show options for reference
            renderOptions();
            lines.push("");
            add(theme.fg("muted", " Your answer:"));
            for (const line of editor.render(width - 2)) {
              add(` ${line}`);
            }
            lines.push("");
            add(theme.fg("dim", isMulti ? " Enter to submit • Esc to cancel" : " Enter to submit • Esc to go back"));
          } else if (currentTab === questions.length) {
            add(theme.fg("accent", theme.bold(" Ready to submit")));
            lines.push("");
            for (const question of questions) {
              const answer = answers.get(question.id);
              if (answer) {
                const prefix = answer.wasCustom ? "(wrote) " : "";
                add(`${theme.fg("muted", ` ${question.label}: `)}${theme.fg("text", prefix + answer.label)}`);
              }
            }
            lines.push("");
            if (allAnswered()) {
              add(theme.fg("success", " Press Enter to submit"));
            } else {
              const missing = questions
                .filter((q) => !answers.has(q.id))
                .map((q) => q.label)
                .join(", ");
              add(theme.fg("warning", ` Unanswered: ${missing}`));
            }
          } else if (q) {
            renderPrompt(q);
            lines.push("");
            renderOptions();
          }

          // Single-question layout mirrors the removed "question" tool exactly:
          // the help line sits directly above the bottom border.
          if (isMulti) {
            lines.push("");
            if (!inputMode) {
              add(theme.fg("dim", " Tab/←→ navigate • ↑↓ select • Enter confirm • Esc cancel"));
            }
          } else if (!inputMode) {
            lines.push("");
            add(theme.fg("dim", " ↑↓ navigate • Enter to select • Esc to cancel"));
          }
          add(theme.fg("accent", "─".repeat(width)));

          cachedLines = lines;
          cachedWidth = width;
          return lines;
        }

        return {
          render,
          invalidate: () => {
            cachedLines = undefined;
            cachedWidth = undefined;
          },
          handleInput,
        };
      });

      if (result.cancelled) {
        return {
          content: [{ type: "text", text: "User cancelled the questionnaire" }],
          details: result,
        };
      }

      const answerLines = result.answers.map((a) => {
        const qLabel = questions.find((q) => q.id === a.id)?.label || a.id;
        if (a.wasCustom) {
          return `${qLabel}: user wrote: ${a.label}`;
        }
        return `${qLabel}: user selected: ${a.index}. ${a.label}`;
      });

      return {
        content: [{ type: "text", text: answerLines.join("\n") }],
        details: result,
      };
    },

    renderCall(args, theme, _context) {
      const raw = args.questions as Question | Question[] | undefined;
      const qs = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const count = qs.length;
      const labels = qs.map((q) => q.label || q.id).join(", ");
      let text = theme.fg("toolTitle", theme.bold("questionnaire "));
      text += theme.fg("muted", `${count} question${count !== 1 ? "s" : ""}`);
      if (labels) {
        text += theme.fg("dim", ` (${truncateToWidth(labels, 40)})`);
      }
      return new Text(text, 0, 0);
    },

    renderResult(result, _options, theme, _context) {
      const details = result.details as QuestionnaireResult | undefined;
      if (!details) {
        const text = result.content[0];
        return new Text(text?.type === "text" ? text.text : "", 0, 0);
      }
      if (details.cancelled) {
        return new Text(theme.fg("warning", "Cancelled"), 0, 0);
      }
      const lines = details.answers.map((a) => {
        if (a.wasCustom) {
          return `${theme.fg("success", "✓ ")}${theme.fg("accent", a.id)}: ${theme.fg("muted", "(wrote) ")}${a.label}`;
        }
        const display = a.index ? `${a.index}. ${a.label}` : a.label;
        return `${theme.fg("success", "✓ ")}${theme.fg("accent", a.id)}: ${display}`;
      });
      return new Text(lines.join("\n"), 0, 0);
    },
  });
}
