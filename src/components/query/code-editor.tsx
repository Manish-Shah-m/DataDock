"use client";
import Editor, { type OnMount } from "@monaco-editor/react";
import { useTheme } from "next-themes";
import * as React from "react";
import { basicSyntaxCheck } from "@/server/adapters/sqlsafety";
import type { SchemaGraph } from "@/lib/types";
import { Spinner } from "@/components/ui";

type Monaco = Parameters<OnMount>[1];
type Ed = Parameters<OnMount>[0];

const SQL_KEYWORDS = ["SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET", "JOIN", "LEFT JOIN", "INNER JOIN", "RIGHT JOIN", "ON", "AS", "AND", "OR", "NOT", "NULL", "IS NULL", "IS NOT NULL", "IN", "BETWEEN", "LIKE", "ILIKE", "DISTINCT", "COUNT", "SUM", "AVG", "MIN", "MAX", "CASE", "WHEN", "THEN", "ELSE", "END", "INSERT INTO", "VALUES", "UPDATE", "SET", "DELETE FROM", "UNION", "WITH", "EXISTS", "ASC", "DESC"];

const g = globalThis as typeof globalThis & { __ddSchema?: { current: SchemaGraph | null }; __ddProv?: boolean };
const schemaRef = (g.__ddSchema ??= { current: null });

export function setCompletionSchema(s: SchemaGraph | null) {
  schemaRef.current = s;
}

function setup(monaco: Monaco) {
  monaco.editor.defineTheme("dd-light", { base: "vs", inherit: true, rules: [], colors: { "editor.background": "#fbfaf7", "editorLineNumber.foreground": "#b5b2a5", "editor.lineHighlightBackground": "#f1f0e9", "editorGutter.background": "#fbfaf7" } });
  monaco.editor.defineTheme("dd-dark", { base: "vs-dark", inherit: true, rules: [], colors: { "editor.background": "#171716", "editorLineNumber.foreground": "#55554e", "editor.lineHighlightBackground": "#1e1e1c", "editorGutter.background": "#171716" } });
  if (g.__ddProv) return;
  g.__ddProv = true;
  monaco.languages.registerCompletionItemProvider("sql", {
    triggerCharacters: [".", " "],
    provideCompletionItems(model: any, position: any) {  // eslint-disable-line @typescript-eslint/no-explicit-any
      const word = model.getWordUntilPosition(position);
      const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
      const before = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: 1, endLineNumber: position.lineNumber, endColumn: position.column });
      const graph = schemaRef.current;
      const suggestions: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
      const dot = /([A-Za-z_][\w$]*)\.\w*$/.exec(before);
      if (dot && graph) {
        const t = graph.tables.find((x) => x.name.toLowerCase() === dot[1].toLowerCase());
        for (const c of t?.columns ?? []) suggestions.push({ label: c.name, kind: monaco.languages.CompletionItemKind.Field, insertText: c.name, detail: c.type, range });
        if (suggestions.length) return { suggestions };
      }
      for (const k of SQL_KEYWORDS) suggestions.push({ label: k, kind: monaco.languages.CompletionItemKind.Keyword, insertText: k, range });
      const seen = new Set<string>();
      for (const t of graph?.tables ?? []) {
        suggestions.push({ label: t.name, kind: monaco.languages.CompletionItemKind.Struct, insertText: t.schema && t.schema !== "public" ? `${t.schema}.${t.name}` : t.name, detail: t.type, range });
        for (const c of t.columns) if (!seen.has(c.name)) { seen.add(c.name); suggestions.push({ label: c.name, kind: monaco.languages.CompletionItemKind.Field, insertText: c.name, detail: `${t.name}.${c.type}`, range }); }
      }
      return { suggestions };
    },
  });
}

export interface CodeEditorProps {
  value: string;
  onChange: (v: string) => void;
  language: "sql" | "json";
  height?: string | number;
  onRun?: () => void;
  onFormat?: () => void;
  minimal?: boolean;
  validateSql?: boolean;
  readOnly?: boolean;
}

/** Monaco with a plain-textarea fallback so the app stays usable if the editor CDN is unreachable. */
export function CodeEditor({ value, onChange, language, height = "100%", onRun, onFormat, minimal, validateSql, readOnly }: CodeEditorProps) {
  const { resolvedTheme } = useTheme();
  const [failed, setFailed] = React.useState(false);
  const [ready, setReady] = React.useState(false);
  const runRef = React.useRef(onRun);
  const fmtRef = React.useRef(onFormat);
  runRef.current = onRun;
  fmtRef.current = onFormat;
  const edRef = React.useRef<Ed | null>(null);
  const monacoRef = React.useRef<Monaco | null>(null);

  React.useEffect(() => {
    const t = setTimeout(() => !ready && setFailed(true), 10_000);
    return () => clearTimeout(t);
  }, [ready]);

  React.useEffect(() => {
    if (!validateSql || !edRef.current || !monacoRef.current) return;
    const model = edRef.current.getModel();
    if (!model) return;
    const msg = basicSyntaxCheck(value);
    monacoRef.current.editor.setModelMarkers(model, "dd", msg ? [{ severity: monacoRef.current.MarkerSeverity.Warning, message: msg, startLineNumber: 1, startColumn: 1, endLineNumber: model.getLineCount(), endColumn: model.getLineMaxColumn(model.getLineCount()) }] : []);
  }, [value, validateSql, ready]);

  if (failed)
    return (
      <textarea value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); onRun?.(); } }} spellCheck={false} className="mono h-full min-h-24 w-full resize-none bg-surface p-3 text-[13px] outline-none" aria-label="Editor (fallback)" />
    );

  return (
    <Editor
      height={height}
      language={language}
      value={value}
      theme={resolvedTheme === "dark" ? "dd-dark" : "dd-light"}
      loading={<div className="flex h-full items-center justify-center gap-2 text-xs text-muted"><Spinner /> Loading editor…</div>}
      beforeMount={setup}
      onMount={(editor, monaco) => {
        edRef.current = editor;
        monacoRef.current = monaco;
        setReady(true);
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current?.());
        editor.addAction({ id: "dd-format", label: "Format query", keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF], run: () => fmtRef.current?.() });
      }}
      onChange={(v) => onChange(v ?? "")}
      options={{
        fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
        fontSize: 13,
        minimap: { enabled: false },
        lineNumbers: minimal ? "off" : "on",
        folding: !minimal,
        glyphMargin: false,
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 2,
        wordWrap: "on",
        renderLineHighlight: minimal ? "none" : "line",
        overviewRulerLanes: 0,
        padding: { top: 8, bottom: 8 },
        readOnly,
        quickSuggestions: language === "sql",
        scrollbar: { alwaysConsumeMouseWheel: false },
      }}
    />
  );
}
