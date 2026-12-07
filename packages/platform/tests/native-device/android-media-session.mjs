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

/** The package's live playback service. An old ANR can also appear in the dump. */
export function playbackServiceRecord(dump, id) {
  const component = `${id}/dev.solidmultiplatform.video.PlaybackService`;
  const lines = dump.split(/\r?\n/);
  for (let at = 0; at < lines.length; at++) {
    const header = /^(\s*)\* ServiceRecord\{\S+ u\d+ (\S+)/.exec(lines[at]);
    if (header?.[2] !== component) continue;
    let end = at + 1;
    while (
      end < lines.length &&
      lines[end].trim() &&
      /^\s*/.exec(lines[end])[0].length > header[1].length
    )
      end++;
    return lines.slice(at, end).join('\n');
  }
  return '';
}
