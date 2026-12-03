/** Read the package's session records and their indented fields. */
export function mediaSessionRecords(dump, id) {
  // The dump ends with audio playback history, which can name this package
  // after another app's session. A mention alone does not identify a record.
  const lines = dump.split(/\r?\n/);
  const records = [];
  lines.forEach((line, at) => {
    const header = /^(\s*)\S.* (\S+?)\/\S+ \(userId=\d+\)$/.exec(line);
    if (header?.[2] !== id) return;
    let end = at + 1;
    while (
      end < lines.length &&
      lines[end].trim() &&
      /^\s*/.exec(lines[end])[0].length > header[1].length
    )
      end++;
    records.push(lines.slice(at, end).join('\n'));
  });
  return records.join('\n');
}
