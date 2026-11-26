declare module 'diff-match-patch' {
  /** [operation, text]: -1 deleted, 0 equal, 1 inserted */
  type Diff = [number, string];
  export default class DiffMatchPatch {
    Diff_Timeout: number;
    diff_main(text1: string, text2: string, checklines?: boolean): Diff[];
    diff_cleanupSemantic(diffs: Diff[]): void;
    diff_prettyHtml(diffs: Diff[]): string;
    diff_linesToChars_(text1: string, text2: string): { chars1: string; chars2: string; lineArray: string[] };
    diff_charsToLines_(diffs: Diff[], lineArray: string[]): void;
  }
}
