export interface DiffLine {
  type: 'added' | 'removed' | 'unchanged';
  text: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

/**
 * Computes line-by-line diff using longest common subsequence (LCS).
 * Used for comparing historical Git snapshots against HEAD.
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const oldLines = oldText === '' ? [] : oldText.split('\n');
  const newLines = newText === '' ? [] : newText.split('\n');

  const m = oldLines.length;
  const n = newLines.length;

  // Initialize DP table of size (m + 1) x (n + 1)
  const dp: number[][] = [];
  for (let i = 0; i <= m; i++) {
    dp.push(new Array<number>(n + 1).fill(0));
  }

  for (let i = 0; i < m; i++) {
    const rowCurrent = dp[i + 1]!;
    const rowPrev = dp[i]!;
    const oldLine = oldLines[i];
    for (let j = 0; j < n; j++) {
      const newLine = newLines[j];
      if (oldLine === newLine) {
        rowCurrent[j + 1] = (rowPrev[j] ?? 0) + 1;
      } else {
        const valLeft = rowCurrent[j] ?? 0;
        const valUp = rowPrev[j + 1] ?? 0;
        rowCurrent[j + 1] = Math.max(valLeft, valUp);
      }
    }
  }

  const stack: DiffLine[] = [];
  let i = m;
  let j = n;

  while (i > 0 || j > 0) {
    const oldLine = i > 0 ? (oldLines[i - 1] ?? '') : '';
    const newLine = j > 0 ? (newLines[j - 1] ?? '') : '';

    if (i > 0 && j > 0 && oldLine === newLine) {
      stack.push({
        type: 'unchanged',
        text: oldLine,
        oldLineNumber: i,
        newLineNumber: j,
      });
      i--;
      j--;
    } else {
      const valLeft = j > 0 ? (dp[i]?.[j - 1] ?? 0) : -1;
      const valUp = i > 0 ? (dp[i - 1]?.[j] ?? 0) : -1;

      if (j > 0 && (i === 0 || valLeft >= valUp)) {
        stack.push({
          type: 'added',
          text: newLine,
          newLineNumber: j,
        });
        j--;
      } else if (i > 0) {
        stack.push({
          type: 'removed',
          text: oldLine,
          oldLineNumber: i,
        });
        i--;
      }
    }
  }

  return stack.reverse();
}
