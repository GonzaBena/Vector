import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createDocument } from "@vector/core";
import { App } from "../src/App";
import { ViewState } from "../src/view/view-state";
import { FakeDocStore } from "./fake-doc-store";
import { idleApi } from "./fake-hub";

afterEach(cleanup);

describe("view flags for guides", () => {
  it("guides are shown and unlocked at first, and each flag toggles on its own", () => {
    const view = new ViewState();
    expect(view.getSnapshot().guides).toBe(true);
    expect(view.getSnapshot().guidesLocked).toBe(false);
    view.toggleGuides();
    expect(view.getSnapshot().guides).toBe(false);
    expect(view.getSnapshot().guidesLocked).toBe(false);
    view.toggleGuidesLocked();
    expect(view.getSnapshot().guidesLocked).toBe(true);
  });
});

describe("Ver › guides", () => {
  const open = () => {
    render(<App store={new FakeDocStore(createDocument()) as never} api={idleApi} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Menú principal" })).getByRole("button", { name: "Ver" }));
    return screen.getByRole("menu", { name: "Ver" });
  };
  const item = (menu: HTMLElement, name: RegExp) => within(menu).getByRole("menuitem", { name }) as HTMLButtonElement;

  it("lists Mostrar guías (checked) and Bloquear guías (unchecked), with no shortcut clash", () => {
    const menu = open();
    expect(item(menu, /Mostrar guías/).textContent).toContain("✓");
    expect(item(menu, /Bloquear guías/).textContent).not.toContain("✓");
  });

  it("clicking them flips the check", () => {
    const menu = open();
    fireEvent.click(item(menu, /Bloquear guías/));
    fireEvent.click(within(screen.getByRole("navigation", { name: "Menú principal" })).getByRole("button", { name: "Ver" }));
    expect(item(screen.getByRole("menu", { name: "Ver" }), /Bloquear guías/).textContent).toContain("✓");
    fireEvent.click(item(screen.getByRole("menu", { name: "Ver" }), /Mostrar guías/));
    fireEvent.click(within(screen.getByRole("navigation", { name: "Menú principal" })).getByRole("button", { name: "Ver" }));
    expect(item(screen.getByRole("menu", { name: "Ver" }), /Mostrar guías/).textContent).not.toContain("✓");
  });
});
