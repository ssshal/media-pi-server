/**
 * Files from a drag-and-drop — folders included, walked recursively.
 *
 * `dataTransfer.files` does not flatten a dropped folder: it arrives as an empty
 * entry with no bytes, so dropping a folder of songs would look like nothing
 * happened. The entries API is the only way to see inside one.
 *
 * Two details that are easy to get wrong and are handled here: `readEntries`
 * returns **at most 100 entries per call**, so it must be called until it comes
 * back empty, and the entry's `file()` is callback-based because the File object
 * is only materialised on request.
 */

async function walk(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    const handle = entry as FileSystemFileEntry;
    // The File object is only materialised when asked for — hence the callback.
    const file = await new Promise<File | null>((resolve) => handle.file(resolve, () => resolve(null)));
    if (file) out.push(file);
    return;
  }

  if (!entry.isDirectory) return;

  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([]))
    );
    if (batch.length === 0) return;
    for (const child of batch) await walk(child, out);
  }
}

export async function filesFromDrop(transfer: DataTransfer): Promise<File[]> {
  const roots: FileSystemEntry[] = [];
  for (const item of Array.from(transfer.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry) roots.push(entry);
  }

  // A browser without the entries API still hands over a flat list, and a drop
  // of plain files arrives the same way, so neither case is a dead end.
  if (roots.length === 0) return Array.from(transfer.files ?? []);

  const files: File[] = [];
  for (const root of roots) await walk(root, files);
  return files;
}

/**
 * Files chosen from a picker, in folder order when the input was a folder.
 *
 * A folder picker sets `webkitRelativePath` ("Album/Disc 1/07 - Song.mp3"), which
 * is the only ordering signal available — and it beats the arbitrary order the
 * filesystem returns.
 */
export function filesFromPicker(input: HTMLInputElement): File[] {
  return Array.from(input.files ?? []).sort((a, b) => {
    const left = (a as File & { webkitRelativePath?: string }).webkitRelativePath || a.name;
    const right = (b as File & { webkitRelativePath?: string }).webkitRelativePath || b.name;
    return left.localeCompare(right, undefined, { numeric: true });
  });
}

const AUDIO_PATTERN = /\.(mp3|m4a|m4b|aac|ogg|oga|opus|flac|wav|weba|mp4)$/i;
const PDF_PATTERN = /\.pdf$/i;

export const isAudioFile = (file: File) => AUDIO_PATTERN.test(file.name);
export const isPdfFile = (file: File) => PDF_PATTERN.test(file.name);
