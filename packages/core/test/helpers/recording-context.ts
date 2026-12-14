import { multiply, type Matrix } from "../../src/geometry/matrix";
import type { Render2DContext } from "../../src/render/context";

/** One recorded event: a method call (`args`) or a property assignment (`value`). */
export type RecordedCall =
  | { kind: "call"; name: string; args: unknown[] }
  | { kind: "set"; name: string; value: unknown };

const METHODS = [
  "save",
  "restore",
  "transform",
  "setTransform",
  "beginPath",
  "moveTo",
  "lineTo",
  "bezierCurveTo",
  "closePath",
  "fill",
  "stroke",
  "clip",
  "setLineDash",
  "drawImage",
] as const;

const PROPS = [
  "fillStyle",
  "strokeStyle",
  "lineWidth",
  "lineCap",
  "lineJoin",
  "miterLimit",
  "globalAlpha",
] as const;

/**
 * A Render2DContext that records every call and property assignment, in order. Property reads
 * return the last assigned value (or the canvas default), so `state()` reflects the live values.
 */
export class RecordingContext {
  readonly log: RecordedCall[] = [];
  readonly ctx: Render2DContext;

  constructor() {
    const values: Record<string, unknown> = {
      fillStyle: "#000000",
      strokeStyle: "#000000",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      miterLimit: 10,
      globalAlpha: 1,
    };
    const stack: Record<string, unknown>[] = [];
    const target: Record<string, unknown> = {};
    // Current transform, tracked so getTransform() answers like a real context (not logged).
    let m: Matrix = [1, 0, 0, 1, 0, 0];
    const matrices: Matrix[] = [];
    for (const name of METHODS) {
      target[name] = (...args: unknown[]) => {
        this.log.push({ kind: "call", name, args });
        if (name === "save") {
          stack.push({ ...values });
          matrices.push(m);
        }
        if (name === "restore") {
          Object.assign(values, stack.pop() ?? {});
          m = matrices.pop() ?? m;
        }
        if (name === "transform") m = multiply(m, args as Matrix);
        if (name === "setTransform") m = args as Matrix;
      };
    }
    target.getTransform = () => {
      const [a, b, c, d, e, f] = m;
      return { a, b, c, d, e, f };
    };
    for (const name of PROPS) {
      Object.defineProperty(target, name, {
        get: () => values[name],
        set: (value: unknown) => {
          this.log.push({ kind: "set", name, value });
          values[name] = value;
        },
      });
    }
    this.ctx = target as unknown as Render2DContext;
  }

  /** Names of the method calls, in order. */
  calls(): string[] {
    return this.log.flatMap((e) => (e.kind === "call" ? [e.name] : []));
  }

  /** Recorded calls of one method. */
  callsOf(name: string): unknown[][] {
    return this.log.flatMap((e) => (e.kind === "call" && e.name === name ? [e.args] : []));
  }

  /** Value of a property at the moment of the n-th call (0-based) of `method`. */
  valueAt(method: string, prop: string, n = 0): unknown {
    let seen = -1;
    const values: Record<string, unknown> = { globalAlpha: 1 };
    const stack: Record<string, unknown>[] = [];
    for (const e of this.log) {
      if (e.kind === "set") values[e.name] = e.value;
      else {
        if (e.name === "save") stack.push({ ...values });
        if (e.name === "restore") Object.assign(values, stack.pop() ?? {});
        if (e.name === method && ++seen === n) return values[prop];
      }
    }
    throw new Error(`no call #${n} of ${method}`);
  }

  /** True when save/restore never go negative and end at zero. */
  balanced(): boolean {
    let depth = 0;
    for (const name of this.calls()) {
      if (name === "save") depth++;
      if (name === "restore" && --depth < 0) return false;
    }
    return depth === 0;
  }
}
