import { createDocument, createRect, readVct, type VctFile } from "@vector/core";
import { afterEach, describe, expect, it } from "vitest";
import { VctEncoder } from "../src/vct-encoder";

const encoders: VctEncoder[] = [];
afterEach(() => void encoders.splice(0).forEach((e) => e.dispose()));
const encoder = (url?: URL) => {
  const failures: string[] = [];
  const e = new VctEncoder((m) => failures.push(m), url);
  encoders.push(e);
  return { e, failures };
};

function file(): VctFile {
  const document = createDocument({ name: "Caja", width: 50, height: 50 });
  document.layers[0]!.children.push(createRect({}, "rgb"));
  document.assets = {
    a1: { id: "a1", kind: "image", path: "assets/a1.png", mime: "image/png", width: 1, height: 1, name: "a.png" },
  };
  return { document, assets: new Map([["a1", new Uint8Array([1, 2, 3])]]), preview: new Uint8Array([9]) };
}

describe("VctEncoder", () => {
  it("builds the same file as writeVct, in the worker, and leaves the originals usable", async () => {
    const { e, failures } = encoder();
    const f = file();
    for (let i = 0; i < 2; i++) {
      const back = readVct(await e.encode(f));
      expect(back.document).toEqual(f.document);
      expect([...back.assets.get("a1")!]).toEqual([1, 2, 3]);
      expect([...back.preview!]).toEqual([9]);
    }
    expect([...f.assets.get("a1")!]).toEqual([1, 2, 3]);
    expect(e.usingWorker).toBe(true);
    expect(failures).toEqual([]);
  });

  it("a file that cannot be built fails with its reason, and the next one works", async () => {
    const { e, failures } = encoder();
    await expect(e.encode({ ...file(), assets: new Map() })).rejects.toMatchObject({
      name: "VctError",
      code: "MISSING_ASSET",
      detail: "a1",
      message: "MISSING_ASSET: a1",
    });
    expect(readVct(await e.encode(file())).document.name).toBe("Caja");
    expect(failures).toEqual([]);
  });

  it("without a working worker it builds the file here, and says so once", async () => {
    const { e, failures } = encoder(new URL("file:///no/existe.mjs"));
    const built = await Promise.all([e.encode(file()), e.encode(file())]);
    for (const b of built) expect(readVct(b).document.name).toBe("Caja");
    expect(readVct(await e.encode(file())).document.name).toBe("Caja");
    expect(e.usingWorker).toBe(false);
    expect(failures).toHaveLength(1);
  });
});
