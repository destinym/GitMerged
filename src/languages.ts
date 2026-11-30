import type { Extension } from "@codemirror/state";
import { javascript } from "@codemirror/lang-javascript";
import { rust } from "@codemirror/lang-rust";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { java } from "@codemirror/lang-java";
import { markdown } from "@codemirror/lang-markdown";

export function languageForPath(filePath: string): Extension[] {
  const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "ts":
    case "tsx":
      return [javascript({ typescript: true, jsx: ext === "tsx" })];
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return [javascript({ jsx: ext === "jsx" })];
    case "rs":
      return [rust()];
    case "py":
      return [python()];
    case "json":
      return [json()];
    case "css":
    case "scss":
      return [css()];
    case "html":
    case "htm":
    case "xml":
    case "svg":
      return [html()];
    case "java":
      return [java()];
    case "md":
    case "markdown":
      return [markdown()];
    default:
      return [];
  }
}
