// A document copied in two forms of the same content (ADR 027): its text,
// Markdown as it always was, and its HTML, which an app that pastes
// formatted text takes instead. When both cannot be written, the text alone
// is; true only when something was written.

export interface CopiedDocument {
  readonly text: string;
  readonly html: string;
}

type Writer = {
  write: (items: ClipboardItem[]) => Promise<void>;
  writeText: (text: string) => Promise<void>;
};

export async function copyDocument(
  document: CopiedDocument,
  clipboard: Writer = navigator.clipboard,
): Promise<boolean> {
  if (typeof ClipboardItem !== "undefined") {
    try {
      await clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([document.text], { type: "text/plain" }),
          "text/html": new Blob([document.html], { type: "text/html" }),
        }),
      ]);
      return true;
    } catch {
      // The text alone, below.
    }
  }
  try {
    await clipboard.writeText(document.text);
    return true;
  } catch {
    return false;
  }
}
