/**
 * CodeMirror 6 for the workbench (ui/workbench/): an editor for a file and a read-only diff, with the
 * language of the file's extension and colors that follow the theme's text color. Loaded on demand.
 */
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting } from '@codemirror/language';
import { unifiedMergeView } from '@codemirror/merge';
import { javascript } from '@codemirror/lang-javascript';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark';

export function languageOf(path: string): Extension {
  const ext = /\.([^./]+)$/.exec(path.toLowerCase())?.[1] ?? '';
  switch (ext) {
    case 'js': case 'mjs': case 'cjs': return javascript();
    case 'jsx': return javascript({ jsx: true });
    case 'ts': case 'mts': case 'cts': return javascript({ typescript: true });
    case 'tsx': return javascript({ jsx: true, typescript: true });
    case 'html': case 'htm': case 'vue': case 'svelte': return html();
    case 'css': case 'scss': case 'less': return css();
    case 'json': case 'jsonc': case 'webmanifest': return json();
    case 'md': case 'markdown': return markdown();
    default: return [];
  }
}

/** whether the theme's text is light (a dark theme) */
function darkTheme(): boolean {
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(document.body).color);
  if (!m) return true;
  const [r, g, b] = m.slice(1).map(Number);
  return 0.299 * r + 0.587 * g + 0.114 * b > 140;
}

function look(): Extension {
  const dark = darkTheme();
  return [
    EditorView.theme({
      '&': { height: '100%', color: 'var(--SmartThemeBodyColor)', backgroundColor: 'transparent', fontSize: '13px' },
      '.cm-scroller': { fontFamily: 'var(--monoFontFamily, ui-monospace, monospace)', lineHeight: '1.5' },
      '.cm-gutters': { backgroundColor: 'transparent', color: 'color-mix(in srgb, var(--SmartThemeBodyColor) 45%, transparent)', border: 'none' },
      '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--SmartThemeBodyColor) 6%, transparent)' },
      '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--SmartThemeBodyColor)' },
      '.cm-panels': { backgroundColor: 'var(--SmartThemeBlurTintColor)', color: 'var(--SmartThemeBodyColor)' },
      '.cm-tooltip': { backgroundColor: 'var(--SmartThemeBlurTintColor)', color: 'var(--SmartThemeBodyColor)' },
    }, { dark }),
    ...(dark ? [syntaxHighlighting(oneDarkHighlightStyle)] : []),
  ];
}

/** the line ends `text` uses: kept when the file is saved */
const lineEndsOf = (text: string) => (/\r\n/.test(text) && !/(^|[^\r])\n/.test(text) ? '\r\n' : '\n');

export interface EditorHooks {
  onChange(text: string): void;
  onSave(): void;
}

/** An editor for `text` (the file at `path`) in `parent`. */
export function createEditor(parent: HTMLElement, text: string, path: string, hooks: EditorHooks): EditorView {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        keymap.of([indentWithTab, { key: 'Mod-s', preventDefault: true, run: () => { hooks.onSave(); return true; } }]),
        EditorState.lineSeparator.of(lineEndsOf(text)),
        // long lines wrap at the tab's width, nothing scrolls sideways
        EditorView.lineWrapping,
        languageOf(path),
        look(),
        EditorView.updateListener.of(u => { if (u.docChanged) hooks.onChange(u.state.doc.toString()); }),
      ],
    }),
  });
}

/** Put `text` in the editor as the file now is (from disk). */
export function replaceText(view: EditorView, text: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

/** A read-only diff: `after` with what `before` had, line by line. */
export function createDiff(parent: HTMLElement, before: string, after: string, path: string): EditorView {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: after,
      extensions: [
        basicSetup,
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.lineWrapping,
        languageOf(path),
        look(),
        unifiedMergeView({ original: before, mergeControls: false, gutter: true }),
      ],
    }),
  });
}
