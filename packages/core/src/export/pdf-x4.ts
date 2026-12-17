import { strToU8 } from "fflate";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFImage,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
} from "pdf-lib";
import { ExportError } from "./svg";

export type PdfStandard = "standard" | "pdf-x4";

export type PdfColorSpaceKind = "cmyk" | "rgb";

export type PdfIccProfile = {
  /** Raw ICC profile bytes (v2 or v4.2, valid `acsp` header). */
  bytes: Uint8Array;
  /** Channel count: 4 for CMYK, 3 for RGB. */
  components: 4 | 3;
  /** Color space kind matching `components`. */
  space: PdfColorSpaceKind;
  /** Standard registry identifier, e.g. "CGATS TR003", "FOGRA39", "sRGB". */
  outputConditionIdentifier: string;
  /** Human-readable condition/profile name. */
  info: string;
  /** Registry URL (default "http://www.color.org"). */
  registryName?: string;
};

export type CmykImageData = {
  width: number;
  height: number;
  /** Packed 8-bit CMYK channels (`width * height * 4`), 0 = 0% ink, 255 = 100% ink. */
  cmyk: Uint8Array;
  /** Optional 8-bit alpha mask (`width * height`), omitted when fully opaque. */
  alpha?: Uint8Array;
};

export type PdfImageCmykConverter = (bytes: Uint8Array, mime: string) => Promise<CmykImageData | null>;

export type PdfExportOptions = {
  /** PDF conformance target. */
  standard: PdfStandard;
  /** Destination OutputIntent profile (required when `standard === "pdf-x4"`). */
  outputIntent?: PdfIccProfile;
  /** sRGB ICC profile used to tag RGB vectors & RGB images under a CMYK OutputIntent. */
  srgbProfile?: PdfIccProfile;
  /** CMYK ICC profile used to tag CMYK vectors/images under an RGB OutputIntent (optional). */
  cmykProfile?: PdfIccProfile;
  /** Optional callback to pre-convert raster images (PNG/JPEG/WebP/effect rasters) to DeviceCMYK. */
  convertImageToCmyk?: PdfImageCmykConverter;
  /** Optional callback to transcode raster images that pdf-lib cannot embed directly (e.g. WebP) to PNG. */
  transcodeImageToPng?: (bytes: Uint8Array, mime: string) => Promise<Uint8Array | null>;
  /** Fixed export timestamp (defaults to `new Date()`). */
  date?: Date;
};

const PDF17_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37] as const; // "%PDF-1.7"
const ASCII_6 = 0x36;

/**
 * Patches the leading `%PDF-1.7` header emitted by pdf-lib to `%PDF-1.6` (ISO 15930-7).
 * Same byte length, so all cross-reference offsets stay valid.
 */
export function patchPdfVersion16(bytes: Uint8Array): Uint8Array {
  if (bytes.length >= PDF17_HEADER.length && PDF17_HEADER.every((b, i) => bytes[i] === b)) {
    bytes[7] = ASCII_6;
  }
  return bytes;
}

/** Pure-JS deterministic 128-bit hex digest (32 uppercase hex chars) for PDF trailer `/ID` and XMP UUIDs. */
export function generatePdfIdHex(seed: string): string {
  const bytes = strToU8(seed);
  // Four independent 32-bit FNV-1a lanes with distinct initial seeds + avalanche mixing.
  const h = new Uint32Array([0x811c9dc5, 0x9e3779b9, 0x243f6a88, 0xb7e15162]);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    for (let lane = 0; lane < 4; lane++) {
      let v = h[lane]! ^ ((b + lane * 37 + i) & 0xff);
      v = Math.imul(v, 0x01000193) >>> 0;
      v = ((v << ((lane * 7 + 5) & 31)) | (v >>> (32 - ((lane * 7 + 5) & 31)))) >>> 0;
      h[lane] = v;
    }
  }
  // Cross-lane finalization (Murmur3 fmix32 style)
  for (let lane = 0; lane < 4; lane++) {
    let v = (h[lane]! ^ h[(lane + 1) & 3]!) >>> 0;
    v ^= v >>> 16;
    v = Math.imul(v, 0x85ebca6b) >>> 0;
    v ^= v >>> 13;
    v = Math.imul(v, 0xc2b2ae35) >>> 0;
    v ^= v >>> 16;
    h[lane] = v >>> 0;
  }
  return Array.from(h, (v) => v.toString(16).padStart(8, "0")).join("").toUpperCase();
}

export function formatUuidFromHex(hex32: string): string {
  const s = hex32.toLowerCase();
  // Set RFC 4122 version 4 and variant bits for valid UUID syntax.
  const ver = "4" + s.slice(13, 16);
  const variantNibble = ((parseInt(s[16]!, 16) & 0x3) | 0x8).toString(16);
  const clk = variantNibble + s.slice(17, 20);
  return `uuid:${s.slice(0, 8)}-${s.slice(8, 12)}-${ver}-${clk}-${s.slice(20, 32)}`;
}

/** ISO 8601 UTC timestamp truncated to whole seconds to match pdf-lib's `PDFString.fromDate`. */
export function formatXmpDate(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Embeds an ICC profile as a compressed stream with `/N` and `/Alternate`, returning its indirect ref. */
export function embedIccProfile(pdf: PDFDocument, profile: PdfIccProfile): PDFRef {
  const alternate = profile.components === 4 ? PDFName.of("DeviceCMYK") : PDFName.of("DeviceRGB");
  const stream = pdf.context.flateStream(profile.bytes, {
    N: profile.components,
    Alternate: alternate,
  });
  return pdf.context.register(stream);
}

/** Attaches a GTS_PDFX OutputIntent dictionary to the document catalog. */
export function attachOutputIntent(pdf: PDFDocument, intent: PdfIccProfile, profileRef: PDFRef): void {
  const dict = pdf.context.obj({
    Type: PDFName.of("OutputIntent"),
    S: PDFName.of("GTS_PDFX"),
    OutputConditionIdentifier: PDFString.of(intent.outputConditionIdentifier),
    RegistryName: PDFString.of(intent.registryName ?? "http://www.color.org"),
    Info: PDFString.of(intent.info),
    DestOutputProfile: profileRef,
  });
  pdf.catalog.set(PDFName.of("OutputIntents"), pdf.context.obj([dict]));
}

/** Sets `/Trapped /False` in the Info dictionary and populates trailer `/ID`. */
export function setPdfX4InfoAndId(pdf: PDFDocument, idHex: string): void {
  const infoRef = pdf.context.trailerInfo.Info;
  if (infoRef) {
    const info = pdf.context.lookup(infoRef);
    if (info instanceof PDFDict) {
      info.set(PDFName.of("Trapped"), PDFName.of("False"));
    }
  }
  const hex = PDFHexString.of(idHex);
  pdf.context.trailerInfo.ID = pdf.context.obj([hex, hex]);
}

/**
 * Builds an uncompressed XMP Metadata stream declaring PDF/X-4 conformance (ISO 15930-7)
 * synchronized with the PDF Info dictionary.
 */
export function attachPdfX4Xmp(
  pdf: PDFDocument,
  meta: {
    title: string;
    creator: string;
    producer: string;
    date: Date;
    documentId: string;
    instanceId: string;
  },
): void {
  const iso = formatXmpDate(meta.date);
  const title = escapeXml(meta.title);
  const creator = escapeXml(meta.creator);
  const producer = escapeXml(meta.producer);
  const xml = [
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>`,
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">`,
    `  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">`,
    `    <rdf:Description rdf:about=""`,
    `      xmlns:dc="http://purl.org/dc/elements/1.1/"`,
    `      xmlns:pdf="http://ns.adobe.com/pdf/1.3/"`,
    `      xmlns:xmp="http://ns.adobe.com/xap/1.0/"`,
    `      xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/"`,
    `      xmlns:pdfxid="http://www.npes.org/pdfx/ns/id/">`,
    `      <dc:format>application/pdf</dc:format>`,
    `      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${title}</rdf:li></rdf:Alt></dc:title>`,
    `      <pdf:Producer>${producer}</pdf:Producer>`,
    `      <pdf:Trapped>False</pdf:Trapped>`,
    `      <xmp:CreatorTool>${creator}</xmp:CreatorTool>`,
    `      <xmp:CreateDate>${iso}</xmp:CreateDate>`,
    `      <xmp:ModifyDate>${iso}</xmp:ModifyDate>`,
    `      <xmp:MetadataDate>${iso}</xmp:MetadataDate>`,
    `      <xmpMM:DocumentID>${escapeXml(meta.documentId)}</xmpMM:DocumentID>`,
    `      <xmpMM:InstanceID>${escapeXml(meta.instanceId)}</xmpMM:InstanceID>`,
    `      <xmpMM:VersionID>1</xmpMM:VersionID>`,
    `      <xmpMM:RenditionClass>default</xmpMM:RenditionClass>`,
    `      <pdfxid:GTS_PDFXVersion>PDF/X-4</pdfxid:GTS_PDFXVersion>`,
    `    </rdf:Description>`,
    `  </rdf:RDF>`,
    `</x:xmpmeta>`,
    `<?xpacket end="w"?>`,
  ].join("\n");
  const bytes = strToU8(xml);
  // ISO 15930-7 requires XMP metadata streams to be uncompressed (no /Filter).
  const stream = pdf.context.stream(bytes, {
    Type: "Metadata",
    Subtype: "XML",
  });
  const ref = pdf.context.register(stream);
  pdf.catalog.set(PDFName.of("Metadata"), ref);
}

/**
 * Ensures an embedded image XObject never uses a device color space forbidden by the OutputIntent.
 * - Under a CMYK OutputIntent: replaces `/DeviceRGB` with `[/ICCBased <srgbRef>]`.
 * - Under an RGB OutputIntent: replaces `/DeviceCMYK` with `[/ICCBased <cmykRef>]`.
 * `/DeviceGray` and matching device spaces are allowed by ISO 15930-7 and left untouched.
 */
export async function tagImageColorSpace(
  pdf: PDFDocument,
  image: PDFImage,
  targetSpace: PdfColorSpaceKind,
  iccRefs: { srgb?: PDFRef; cmyk?: PDFRef },
): Promise<void> {
  await image.embed();
  const obj = pdf.context.lookup(image.ref);
  if (!(obj instanceof PDFRawStream)) return;
  const cs = obj.dict.get(PDFName.of("ColorSpace"));
  if (targetSpace === "cmyk" && cs === PDFName.of("DeviceRGB")) {
    if (!iccRefs.srgb) {
      throw new ExportError("INVALID_PDF_OPTIONS", "pdf-x4 CMYK export with RGB images requires srgbProfile");
    }
    obj.dict.set(PDFName.of("ColorSpace"), pdf.context.obj([PDFName.of("ICCBased"), iccRefs.srgb]));
  } else if (targetSpace === "rgb" && cs === PDFName.of("DeviceCMYK")) {
    if (!iccRefs.cmyk) {
      throw new ExportError("INVALID_PDF_OPTIONS", "pdf-x4 RGB export with CMYK images requires cmykProfile");
    }
    obj.dict.set(PDFName.of("ColorSpace"), pdf.context.obj([PDFName.of("ICCBased"), iccRefs.cmyk]));
  } else if (cs instanceof PDFArray && cs.size() > 0 && cs.get(0) === PDFName.of("Indexed")) {
    const base = cs.get(1);
    if (targetSpace === "cmyk" && base === PDFName.of("DeviceRGB")) {
      if (!iccRefs.srgb) {
        throw new ExportError("INVALID_PDF_OPTIONS", "pdf-x4 CMYK export with indexed RGB images requires srgbProfile");
      }
      cs.set(1, pdf.context.obj([PDFName.of("ICCBased"), iccRefs.srgb]));
    } else if (targetSpace === "rgb" && base === PDFName.of("DeviceCMYK")) {
      if (!iccRefs.cmyk) {
        throw new ExportError("INVALID_PDF_OPTIONS", "pdf-x4 RGB export with indexed CMYK images requires cmykProfile");
      }
      cs.set(1, pdf.context.obj([PDFName.of("ICCBased"), iccRefs.cmyk]));
    }
  }
}

/**
 * Embeds raw 8-bit CMYK raster bytes as a lossless (`FlateDecode`) `/DeviceCMYK` Image XObject,
 * attaching an 8-bit `/DeviceGray` `/SMask` stream when `data.alpha` is provided.
 */
export function embedCmykImage(pdf: PDFDocument, data: CmykImageData): PDFRef {
  const expectedCmyk = data.width * data.height * 4;
  if (data.width <= 0 || data.height <= 0 || data.cmyk.byteLength !== expectedCmyk) {
    throw new ExportError(
      "INVALID_PDF_OPTIONS",
      `invalid CMYK image buffer: expected ${expectedCmyk} bytes for ${data.width}x${data.height}, got ${data.cmyk.byteLength}`,
    );
  }
  let smaskRef: PDFRef | undefined;
  if (data.alpha !== undefined) {
    const expectedAlpha = data.width * data.height;
    if (data.alpha.byteLength !== expectedAlpha) {
      throw new ExportError(
        "INVALID_PDF_OPTIONS",
        `invalid alpha mask buffer: expected ${expectedAlpha} bytes for ${data.width}x${data.height}, got ${data.alpha.byteLength}`,
      );
    }
    const smaskStream = pdf.context.flateStream(data.alpha, {
      Type: "XObject",
      Subtype: "Image",
      Width: data.width,
      Height: data.height,
      ColorSpace: "DeviceGray",
      BitsPerComponent: 8,
    });
    smaskRef = pdf.context.register(smaskStream);
  }
  const imgStream = pdf.context.flateStream(data.cmyk, {
    Type: "XObject",
    Subtype: "Image",
    Width: data.width,
    Height: data.height,
    ColorSpace: "DeviceCMYK",
    BitsPerComponent: 8,
    ...(smaskRef ? { SMask: smaskRef } : {}),
  });
  return pdf.context.register(imgStream);
}
