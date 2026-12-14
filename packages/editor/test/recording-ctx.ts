/** A 2D context stand-in that records method calls and property writes, in order. */
export type Call = { name: string; args: unknown[] };

export type RecordingContext = CanvasRenderingContext2D & { calls: Call[]; canvas: { width: number; height: number } };

export function recordingContext(width = 1000, height = 800): RecordingContext {
  const calls: Call[] = [];
  const state: Record<string | symbol, unknown> = { canvas: { width, height } };
  return new Proxy(state, {
    get(target, prop) {
      if (prop === "calls") return calls;
      if (prop in target) return target[prop];
      if (prop === "measureText") return (t: string) => ({ width: t.length * 6 });
      if (prop === "getTransform") return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
      return (...args: unknown[]) => void calls.push({ name: String(prop), args });
    },
    set(target, prop, value) {
      target[prop] = value;
      calls.push({ name: `${String(prop)}=`, args: [value] });
      return true;
    },
  }) as unknown as RecordingContext;
}

export const names = (calls: Call[]) => calls.map((c) => c.name);
