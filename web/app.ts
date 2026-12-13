// Syzygy web UI. Runs the engine in the page: no server, no network.
import {
  type EmittedSpan,
  Engine,
  type GenerateResult,
  type HeadScores,
} from "../src/engine.ts";
import type { SourceDocument } from "../src/store.ts";
import { exampleCorpus } from "./corpus.ts";

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const form = $<HTMLFormElement>("controls");
const promptInput = $<HTMLTextAreaElement>("prompt");
const contextInput = $<HTMLTextAreaElement>("context");
const maxTokensInput = $<HTMLInputElement>("max-tokens");
const temperatureInput = $<HTMLInputElement>("temperature");
const seedInput = $<HTMLInputElement>("seed");
const corpusSummary = $("corpus-summary");
const filesInput = $<HTMLInputElement>("files");
const pasteName = $<HTMLInputElement>("paste-name");
const pasteText = $<HTMLTextAreaElement>("paste-text");
const statusLine = $("status");
const output = $("output");
const details = $("details");
const sourceName = $("source-name");
const source = $("source");

let corpus: SourceDocument[] = [];
let engine: Engine | undefined;
let contextDocs: SourceDocument[] = [];
let spans: EmittedSpan[] = [];
let spanElements: HTMLElement[] = [];
let selected = -1;

const HEADS: [keyof HeadScores, string][] = [
  ["continuity", "Continuity"],
  ["frequency", "Frequency"],
  ["relevance", "Relevance"],
  ["copy", "Copy"],
  ["antiLoop", "Anti-loop (penalty)"],
];

function setCorpus(documents: SourceDocument[]): void {
  corpus = documents;
  engine = documents.length > 0 ? Engine.fromDocuments(documents) : undefined;
  const names = documents.map((d) => d.id).join(", ");
  corpusSummary.textContent = documents.length
    ? `${documents.length} document(s), ${engine!.tokenCount} tokens: ${names}`
    : "No documents. Add some to generate.";
}

function addDocuments(added: SourceDocument[]): void {
  const byId = new Map(corpus.map((d) => [d.id, d]));
  for (const doc of added) byId.set(doc.id, doc);
  setCorpus([...byId.values()]);
}

async function readFiles(files: FileList | File[]): Promise<void> {
  const added: SourceDocument[] = [];
  for (const file of files) {
    added.push({ id: file.name, text: await file.text() });
  }
  if (added.length > 0) addDocuments(added);
}

function generate(): void {
  if (!engine) {
    showRefusal("No corpus. Add documents first.");
    return;
  }
  const context = contextInput.value;
  contextDocs = context.trim() ? [{ id: "context", text: context }] : [];
  const result = engine.generate(promptInput.value, {
    maxTokens: numberOr(maxTokensInput.value, 40),
    temperature: numberOr(temperatureInput.value, 0),
    seed: numberOr(seedInput.value, 1),
    contextDocuments: contextDocs.length ? contextDocs : undefined,
  });
  render(result);
}

function numberOr(value: string, fallback: number): number {
  const n = Number(value);
  return value.trim() !== "" && Number.isFinite(n) ? n : fallback;
}

function showRefusal(message: string): void {
  spans = [];
  spanElements = [];
  selected = -1;
  output.replaceChildren();
  details.replaceChildren();
  source.replaceChildren();
  sourceName.textContent = "";
  statusLine.className = "refused";
  statusLine.textContent = message;
}

function render(result: GenerateResult): void {
  if (result.refused) {
    showRefusal(
      "Refused: the corpus does not cover this prompt, so nothing was generated.",
    );
    return;
  }
  spans = result.spans;
  statusLine.className = "";
  statusLine.textContent = `${spans.length} span(s). Stopped: ${stopText(result.stopReason)}`;

  // Lay each span over the output text in order; what lies between spans
  // is the separator the engine inserted.
  const nodes: Node[] = [];
  spanElements = [];
  let cursor = 0;
  spans.forEach((span, i) => {
    const at = result.text.indexOf(span.text, cursor);
    const start = at === -1 ? cursor : at;
    if (start > cursor) {
      nodes.push(document.createTextNode(result.text.slice(cursor, start)));
    }
    const el = document.createElement("mark");
    el.className =
      `span tone-${i % 3}` +
      (span.source.store === "context" ? " from-context" : "");
    el.tabIndex = i === 0 ? 0 : -1;
    el.dataset.index = String(i);
    el.setAttribute("role", "button");
    el.setAttribute(
      "aria-label",
      `Span ${i + 1} of ${spans.length}: ${span.text}. From ${span.source.store}:${span.source.document}.`,
    );
    el.textContent = span.text;
    nodes.push(el);
    spanElements.push(el);
    cursor = start + span.text.length;
  });
  if (cursor < result.text.length) {
    nodes.push(document.createTextNode(result.text.slice(cursor)));
  }
  output.replaceChildren(...nodes);
  select(0, false);
}

function stopText(reason: GenerateResult["stopReason"]): string {
  switch (reason) {
    case "max-tokens":
      return "reached max tokens.";
    case "sentence-complete":
      return "finished the sentence.";
    case "insufficient-coverage":
      return "the corpus did not cover what came next.";
  }
}

function documentFor(span: EmittedSpan): SourceDocument | undefined {
  const docs = span.source.store === "context" ? contextDocs : corpus;
  return docs.find((d) => d.id === span.source.document);
}

function select(index: number, focus: boolean): void {
  if (index < 0 || index >= spans.length) return;
  if (selected >= 0 && spanElements[selected]) {
    spanElements[selected].classList.remove("selected");
    spanElements[selected].setAttribute("aria-pressed", "false");
    spanElements[selected].tabIndex = -1;
  }
  selected = index;
  const el = spanElements[index];
  el.classList.add("selected");
  el.setAttribute("aria-pressed", "true");
  el.tabIndex = 0;
  if (focus) el.focus();

  const span = spans[index];
  showDetails(span, index);
  showSource(span);
}

function showDetails(span: EmittedSpan, index: number): void {
  const { store, document: doc, start, end } = span.source;
  const rows = HEADS.map(([key, label]) => {
    const value = span.heads[key];
    return (
      `<tr><th scope="row">${label}</th><td>${value.toFixed(3)}</td>` +
      `<td><span class="bar" style="--v:${Math.min(Math.abs(value), 1)}"></span></td></tr>`
    );
  }).join("");
  details.innerHTML = `
    <h3>Span ${index + 1} of ${spans.length}</h3>
    <dl>
      <dt>Source</dt><dd id="cite" data-store="${esc(store)}" data-document="${esc(doc)}" data-start="${start}" data-end="${end}">${esc(store)}:${esc(doc)} chars ${start}&ndash;${end}</dd>
      <dt>Match length</dt><dd>${span.matchLength} context token(s)</dd>
      <dt>Occurrences</dt><dd>${span.occurrences}</dd>
      <dt>Score</dt><dd>${span.score.toFixed(3)}</dd>
    </dl>
    <table><caption>Heads</caption><tbody>${rows}</tbody></table>`;
}

function showSource(span: EmittedSpan): void {
  const doc = documentFor(span);
  const { store, start, end } = span.source;
  sourceName.textContent = `${store}:${span.source.document}`;
  if (!doc) {
    source.textContent = "(document not found)";
    return;
  }
  const mark = document.createElement("mark");
  mark.id = "source-highlight";
  mark.textContent = doc.text.slice(start, end);
  source.replaceChildren(
    document.createTextNode(doc.text.slice(0, start)),
    mark,
    document.createTextNode(doc.text.slice(end)),
  );
  mark.scrollIntoView({ block: "center", behavior: "instant" });
}

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// Events.

form.addEventListener("submit", (event) => {
  event.preventDefault();
  generate();
});

output.addEventListener("click", (event) => onSpanEvent(event, true));
output.addEventListener("mouseover", (event) => onSpanEvent(event, false));
output.addEventListener("focusin", (event) => onSpanEvent(event, false));

function onSpanEvent(event: Event, focus: boolean): void {
  const el = (event.target as HTMLElement).closest<HTMLElement>("mark.span");
  if (!el) return;
  const index = Number(el.dataset.index);
  if (index !== selected) select(index, focus);
}

output.addEventListener("keydown", (event) => {
  if (selected < 0) return;
  const moves: Record<string, number> = {
    ArrowRight: selected + 1,
    ArrowDown: selected + 1,
    ArrowLeft: selected - 1,
    ArrowUp: selected - 1,
    Home: 0,
    End: spans.length - 1,
  };
  if (event.key in moves) {
    event.preventDefault();
    select(Math.max(0, Math.min(spans.length - 1, moves[event.key])), true);
  } else if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    select(selected, true);
  }
});

filesInput.addEventListener("change", async () => {
  if (filesInput.files) await readFiles(filesInput.files);
  filesInput.value = "";
});

$("reset-corpus").addEventListener("click", () => setCorpus(exampleCorpus));

$("paste-add").addEventListener("click", () => {
  const text = pasteText.value;
  if (!text.trim()) return;
  addDocuments([{ id: pasteName.value.trim() || "pasted.md", text }]);
  pasteText.value = "";
});

document.addEventListener("dragover", (event) => {
  event.preventDefault();
  document.body.classList.add("dropping");
});
document.addEventListener("dragleave", (event) => {
  if (event.relatedTarget === null) document.body.classList.remove("dropping");
});
document.addEventListener("drop", async (event) => {
  event.preventDefault();
  document.body.classList.remove("dropping");
  const files = event.dataTransfer?.files;
  if (files?.length) await readFiles(files);
});

setCorpus(exampleCorpus);
document.body.dataset.ready = "true";
