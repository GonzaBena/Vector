import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Dialog, useModalOpen } from "../src/ui/dialogs/Dialog";

afterEach(cleanup);

function Probe() {
  return <output>{String(useModalOpen())}</output>;
}

it("useModalOpen follows the dialogs opening and closing", () => {
  const page = (open: boolean) => (
    <>
      <Probe />
      {open && (
        <Dialog title="Prueba" onCancel={() => {}} footer={null}>
          <p>Hola</p>
        </Dialog>
      )}
    </>
  );
  const { rerender } = render(page(false));
  const shown = () => screen.getByRole("status", { hidden: true }).textContent;
  expect(shown()).toBe("false");
  rerender(page(true));
  expect(shown()).toBe("true");
  rerender(page(false));
  expect(shown()).toBe("false");
});
