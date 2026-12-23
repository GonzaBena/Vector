import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FileFlows } from "../src/actions/file";
import type { DirListing } from "../src/net/api";
import { FolderBrowser, useFolder } from "../src/ui/dialogs/FolderBrowser";

afterEach(cleanup);

/** A folder browser whose listings arrive when the test says so. */
function setup() {
  const asked: { dir: string | undefined; arrive(): Promise<void> }[] = [];
  const remembered: string[] = [];
  const listDir = (dir?: string) =>
    new Promise<DirListing>((resolve) => {
      asked.push({ dir, arrive: () => act(async () => resolve({ dir: dir ?? "/home/u", parent: "/", entries: [] })) });
    });
  const flows = { api: { listDir }, lastDir: undefined, rememberDir: (d: string) => remembered.push(d) } as unknown as FileFlows;
  function Host() {
    const folder = useFolder(flows);
    return (
      <>
        <FolderBrowser folder={folder} selected={null} onSelect={() => {}} />
        <output>{folder.listing?.dir}</output>
      </>
    );
  }
  render(<Host />);
  const field = screen.getByLabelText("Carpeta") as HTMLInputElement;
  return { asked, remembered, field, shown: () => screen.getByRole("status").textContent };
}

describe("FolderBrowser with slow listings", () => {
  it("keeps the typed path when the first folder arrives late", async () => {
    const s = setup();
    fireEvent.change(s.field, { target: { value: "/cajas" } });
    await s.asked[0]!.arrive();
    expect(s.field.value).toBe("/cajas");
    fireEvent.keyDown(s.field, { key: "Enter" });
    expect(s.asked[1]!.dir).toBe("/cajas");
    await s.asked[1]!.arrive();
    expect(s.shown()).toBe("/cajas");
  });

  it("ignores a folder that arrives after a later one", async () => {
    const s = setup();
    fireEvent.change(s.field, { target: { value: "/cajas" } });
    fireEvent.keyDown(s.field, { key: "Enter" });
    await s.asked[1]!.arrive();
    await s.asked[0]!.arrive();
    expect(s.shown()).toBe("/cajas");
    expect(s.field.value).toBe("/cajas");
    expect(s.remembered).toEqual(["/cajas"]);
  });

  it("shows the new path after moving with the up button, whatever was typed", async () => {
    const s = setup();
    await s.asked[0]!.arrive();
    fireEvent.change(s.field, { target: { value: "/half-typed" } });
    fireEvent.click(screen.getByLabelText("Subir una carpeta"));
    await s.asked[1]!.arrive();
    expect(s.field.value).toBe("/");
  });
});
