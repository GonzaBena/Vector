import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream, PDFRef, type PDFObject } from "pdf-lib";

function streamText(obj: PDFObject | undefined, doc: PDFDocument): string {
  const resolved = obj instanceof PDFRef ? doc.context.lookup(obj) : obj;
  if (resolved instanceof PDFArray) {
    return resolved
      .asArray()
      .map((o) => streamText(o, doc))
      .join("\n");
  }
  if (resolved instanceof PDFRawStream) {
    return new TextDecoder("latin1").decode(decodePDFRawStream(resolved).decode());
  }
  throw new Error(`unexpected content object: ${String(resolved)}`);
}

/** Decoded content stream(s) of a page (default: the first), concatenated. */
export async function pageContent(bytes: Uint8Array, index = 0): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const page = doc.getPage(index);
  return streamText(page.node.Contents(), doc);
}
