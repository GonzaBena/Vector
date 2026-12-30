import { applyToPoint, invert, ISO_YAW, type Box, type IsoCamera as Camera, type IsoCorner, type Matrix, type Point } from "@vector/core";
import { PX_PER_MM, type Viewport } from "./viewport";

const TILT_MS = 650;
const TURN_MS = 450;
const EASE = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** The same angle, as near to `from` as it gets: turns take the short way. */
const near = (angle: number, from: number) => angle - 360 * Math.round((angle - from) / 360);

type Framing = { zoom: number; x: number; y: number };
type Tween = { start: number; ms: number; from: Camera; to: Camera; /** Zoom and screen position of the pivot; null once the user moves the view. */ view: { from: Framing; to: Framing } | null };

type Options = {
  viewport: Viewport;
  /** The box (view mm) of everything the 3D view shows from `camera`. */
  bounds(camera: Camera): Box | null;
  /** Plan → view on the ground, from `camera`. */
  ground(camera: Camera): Matrix;
  /** Whether movements are skipped. */
  still(): boolean;
};

/**
 * The camera of the 3D view and its movements. It turns the plan around a pivot while the viewport
 * keeps doing the pan and the zoom, so the wheel and the hand work as always. Leaving returns the
 * plan to where it was, unless the user moved the view meanwhile.
 */
export class IsoCameraMotion {
  private camera: Camera = { yaw: 0, tilt: 0, pivot: { x: 0, y: 0 } };
  private tween: Tween | null = null;
  /** The plan's own zoom and pan, from before entering. */
  private plan: { zoom: number; panX: number; panY: number } | null = null;
  /** Everything was in sight when entering: each corner is framed whole too. */
  private framed = false;
  private touched = false;
  private driving = false;
  private last = { zoom: 0, panX: 0, panY: 0 };

  constructor(private readonly o: Options) {}

  /** The canvas shows the 3D view, or is on its way to or from it. */
  get active(): boolean {
    return this.tween !== null || this.camera.tilt > 0;
  }

  get moving(): boolean {
    return this.tween !== null;
  }

  get current(): Camera {
    return this.camera;
  }

  /** The plan point on the ground under a screen point. */
  toPlan(screen: Point): Point {
    const p = this.o.viewport.toPage(screen);
    return this.active ? applyToPoint(invert(this.o.ground(this.camera)), p) : p;
  }

  /** Goes to `corner`, or back to the plan with null. `framed`: whether the whole plan is in sight now. */
  show(corner: IsoCorner | null, now: number, framed: boolean): void {
    if (corner === null && !this.active) return;
    const vp = this.o.viewport;
    const entering = !this.active;
    if (entering) {
      this.plan = { zoom: vp.zoom, panX: vp.panX, panY: vp.panY };
      this.framed = framed;
      this.touched = false;
    }
    // Everything turns around what is in the middle of the view: moving the pivot there changes nothing on screen.
    const middle = { x: vp.width / 2, y: vp.height / 2 };
    const pivot = this.toPlan(middle);
    const k = vp.pxPerMm();
    this.drive({ zoom: vp.zoom, panX: middle.x - pivot.x * k, panY: middle.y - pivot.y * k });

    const from: Camera = { ...this.camera, pivot };
    const to: Camera = corner === null ? { yaw: near(0, from.yaw), tilt: 0, pivot } : { yaw: near(ISO_YAW[corner], from.yaw), tilt: 1, pivot };
    this.camera = from;
    const here: Framing = { zoom: vp.zoom, ...middle };
    let there = here;
    if (!this.touched && corner === null && this.plan) {
      const pk = this.plan.zoom * PX_PER_MM;
      there = { zoom: this.plan.zoom, x: this.plan.panX + pivot.x * pk, y: this.plan.panY + pivot.y * pk };
    } else if (!this.touched && this.framed) there = this.fitted(to) ?? here;
    const ms = this.o.still() ? 0 : from.tilt === 1 && to.tilt === 1 ? TURN_MS : TILT_MS;
    this.tween = { start: now, ms, from, to, view: { from: here, to: there } };
    if (ms === 0) this.step(now);
  }

  /** Frames everything from where the camera is (Ajustar página). */
  frame(now: number): void {
    this.touched = false;
    this.framed = true;
    const to = this.tween?.to ?? this.camera;
    const there = this.fitted(to);
    if (!there) return;
    const { x, y } = this.o.viewport.toScreen(this.camera.pivot);
    const here = { zoom: this.o.viewport.zoom, x, y };
    this.tween = { start: now, ms: this.o.still() ? 0 : TURN_MS, from: this.camera, to, view: { from: here, to: there } };
    if (this.tween.ms === 0) this.step(now);
  }

  /** Moves on to `now`. */
  step(now: number): void {
    const t = this.tween;
    if (t === null) return;
    const linear = t.ms === 0 ? 1 : Math.min(1, Math.max(0, (now - t.start) / t.ms));
    const e = EASE(linear);
    this.camera =
      linear === 1
        ? { ...t.to, yaw: t.to.tilt === 0 ? 0 : near(t.to.yaw, 180) }
        : { yaw: lerp(t.from.yaw, t.to.yaw, e), tilt: lerp(t.from.tilt, t.to.tilt, e), pivot: t.to.pivot };
    if (linear === 1) this.tween = null;
    if (t.view) {
      const { from, to } = t.view;
      const zoom = linear === 1 ? to.zoom : Math.exp(lerp(Math.log(from.zoom), Math.log(to.zoom), e));
      const k = zoom * PX_PER_MM;
      this.drive({ zoom, panX: lerp(from.x, to.x, e) - t.to.pivot.x * k, panY: lerp(from.y, to.y, e) - t.to.pivot.y * k });
    }
  }

  /** The viewport changed: if it was the user panning or zooming, the view is theirs from here on. */
  viewportChanged(): void {
    const { zoom, panX, panY } = this.o.viewport;
    if (this.driving || !this.active || (zoom === this.last.zoom && panX === this.last.panX && panY === this.last.panY)) return;
    this.touched = true;
    if (this.tween) this.tween.view = null;
  }

  private drive(cam: { zoom: number; panX: number; panY: number }): void {
    this.driving = true;
    this.o.viewport.restore(cam);
    this.driving = false;
    const { zoom, panX, panY } = this.o.viewport;
    this.last = { zoom, panX, panY };
  }

  /** The zoom and pivot position that show everything from `camera`, as `Viewport.fitRect` would. */
  private fitted(camera: Camera): Framing | null {
    const box = this.o.bounds(camera);
    const vp = this.o.viewport;
    if (!box || vp.width <= 0 || vp.height <= 0) return null;
    const probe = vp.framing(box);
    const k = probe.zoom * PX_PER_MM;
    return { zoom: probe.zoom, x: probe.panX + camera.pivot.x * k, y: probe.panY + camera.pivot.y * k };
  }
}
